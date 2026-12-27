"""Coordinateurs : une source = un coordinateur, une mémoire et un bouton « Actualiser »."""

from __future__ import annotations

from datetime import datetime, time, timedelta
import logging
from typing import Any

from homeassistant.config_entries import ConfigEntry, ConfigSubentry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed
from homeassistant.util import dt as dt_util

import xml.etree.ElementTree as ET

from .api import (
    ApiError,
    AuthError,
    GaresConnexionsClient,
    IdfmLignesClient,
    PrimClient,
    RateLimitError,
    SncfClient,
    fetch_siri_et,
    line_code,
    parse_ascenseurs,
    parse_line_disruptions,
    parse_siri_platforms,
)
from .const import (
    CONF_COUNT,
    CONF_END,
    CONF_FROM,
    CONF_IDFM_ID,
    CONF_LINE_ID,
    CONF_LAT,
    CONF_LON,
    CONF_NIGHT_END,
    CONF_NIGHT_PAUSE,
    CONF_NIGHT_START,
    CONF_SNCF_ID,
    CONF_START,
    CONF_STOP_ID,
    CONF_TO,
    DEFAULT_NIGHT_END,
    DEFAULT_NIGHT_START,
    DOMAIN,
    SRC_GARES_INFOS,
    SRC_IDFM_DEPARTS,
    SRC_IDFM_ASCENSEURS,
    SRC_IDFM_TRAFIC,
    SRC_SNCF,
    SRC_SNCF_VOIES,
    SUB_GARE,
    SUB_GARE_IDFM,
    SUB_GARE_SNCF,
    SUB_LIGNE_IDFM,
    SUB_TRAJET_SNCF,
)

_LOGGER = logging.getLogger(__name__)


def _parse_time(value: str | None, default: str) -> time:
    try:
        return time.fromisoformat(value or default)
    except ValueError:
        return time.fromisoformat(default)


def _creneau(now: datetime, start: time, end: time) -> tuple[datetime, datetime]:
    """Début et fin du créneau d'un trajet : aujourd'hui, demain s'il est fini, hier s'il passe minuit."""
    begin = datetime.combine(now.date(), start)
    limit = datetime.combine(now.date(), end)
    if limit <= begin:
        # Créneau qui passe minuit (ex. 22:00 → 02:00) : après minuit on est encore dans celui d'hier.
        if now <= limit:
            begin -= timedelta(days=1)
        else:
            limit += timedelta(days=1)
    elif now > limit:
        begin += timedelta(days=1)
        limit += timedelta(days=1)
    return begin, limit


class ComposteurCoordinator(DataUpdateCoordinator[dict[str, dict[str, Any]]]):
    """Base : garde la dernière réponse valide de chaque sous-entrée.

    data = {subentry_id: {"donnees": …, "maj": iso, "memorise": bool, "erreur": str | None}}
    """

    source: str = ""
    subentry_types: tuple[str, ...] = ()

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry, minutes: int) -> None:
        super().__init__(
            hass,
            _LOGGER,
            config_entry=entry,
            name=f"{DOMAIN}_{self.source}",
            update_interval=timedelta(minutes=max(1, minutes)),
        )
        self._store: Store[dict[str, Any]] = Store(hass, 1, f"{DOMAIN}.{entry.entry_id}.{self.source}")
        self.last_success: datetime | None = None
        self.refus_429 = 0
        self.last_error: str | None = None
        self._forced = False
        self.data = {}

    def target(self, sub: ConfigSubentry) -> str | None:
        """Identifiant que cette source interroge pour la sous-entrée, ou None si elle n'est pas concernée.

        Une « gare » unifiée porte les deux identifiants (IDFM et SNCF) : chaque source prend le sien.
        """
        if sub.subentry_type not in self.subentry_types:
            return None
        return sub.data.get(CONF_STOP_ID) or sub.data.get(CONF_LINE_ID)

    @property
    def subentries(self) -> list[ConfigSubentry]:
        return [s for s in self.config_entry.subentries.values() if self.target(s)]

    async def async_load(self) -> None:
        """Recharge la mémoire du dernier démarrage (évite un écran vide ou un 429 au démarrage)."""
        stored = await self._store.async_load() or {}
        ids = {s.subentry_id for s in self.subentries}
        self.data = {k: {**v, "memorise": True} for k, v in (stored.get("data") or {}).items() if k in ids}
        if stored.get("last_success"):
            self.last_success = dt_util.parse_datetime(stored["last_success"])
        self.refus_429 = int(stored.get("refus_429") or 0)

    def _night(self) -> bool:
        opts = self.config_entry.options
        if not opts.get(CONF_NIGHT_PAUSE, True):
            return False
        start = _parse_time(opts.get(CONF_NIGHT_START), DEFAULT_NIGHT_START)
        end = _parse_time(opts.get(CONF_NIGHT_END), DEFAULT_NIGHT_END)
        now = dt_util.now().time()
        return start <= now < end if start <= end else (now >= start or now < end)

    async def _async_update_data(self) -> dict[str, dict[str, Any]]:
        subs = self.subentries
        if not subs:
            return {}
        # Une actualisation demandée (bouton) passe outre la pause de nuit.
        if self._night() and self.data and not self._forced:
            return self.data
        self._forced = False
        result = dict(self.data or {})
        ok = 0
        errors: list[str] = []
        try:
            fresh = await self._fetch(subs)
        except AuthError as err:
            raise UpdateFailed(f"Clé refusée par l'API : {err}") from err
        except RateLimitError:
            self.refus_429 += 1
            fresh = {}
            errors.append("429")
        except ApiError as err:
            fresh = {}
            errors.append(str(err))
        now = dt_util.now().isoformat()
        for sub in subs:
            sid = sub.subentry_id
            value = fresh.get(sid)
            if isinstance(value, Exception):
                if isinstance(value, RateLimitError):
                    self.refus_429 += 1
                errors.append(str(value))
                value = None
            if value is not None:
                ok += 1
                result[sid] = {"donnees": value, "maj": now, "memorise": False, "erreur": None}
            elif sid in result:
                result[sid] = {**result[sid], "memorise": True, "erreur": errors[-1] if errors else None}
        for sid in list(result):
            if sid not in {s.subentry_id for s in subs}:
                result.pop(sid)
        self.last_error = errors[-1] if errors else None
        if ok:
            self.last_success = dt_util.now()
        elif not result:
            raise UpdateFailed(self.last_error or "aucune donnée")
        self._store.async_delay_save(
            lambda: {
                "data": result,
                "last_success": self.last_success.isoformat() if self.last_success else None,
                "refus_429": self.refus_429,
            },
            5,
        )
        return result

    async def async_force_refresh(self) -> None:
        self._forced = True
        await self.async_request_refresh()

    async def _fetch(self, subs: list[ConfigSubentry]) -> dict[str, Any]:
        raise NotImplementedError


class IdfmDepartsCoordinator(ComposteurCoordinator):
    source = SRC_IDFM_DEPARTS
    subentry_types = (SUB_GARE_IDFM, SUB_GARE)

    def __init__(
        self, hass: HomeAssistant, entry: ConfigEntry, minutes: int, client: PrimClient, lignes: IdfmLignesClient | None = None
    ) -> None:
        super().__init__(hass, entry, minutes)
        self.client = client
        self._lignes = lignes
        self._apparences: dict[str, dict[str, str]] = {}  # code de ligne → numéro public et couleurs

    def target(self, sub: ConfigSubentry) -> str | None:
        if sub.subentry_type == SUB_GARE:
            return sub.data.get(CONF_IDFM_ID) or None
        return super().target(sub)

    async def _fetch(self, subs: list[ConfigSubentry]) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for sub in subs:
            try:
                out[sub.subentry_id] = await self.client.stop_monitoring(self.target(sub))
            except AuthError:
                raise
            except ApiError as err:
                out[sub.subentry_id] = err
        await self._habiller(out)
        return out

    async def _habiller(self, out: dict[str, Any]) -> None:
        """Ajoute à chaque départ le numéro public de la ligne et ses couleurs (référentiel ouvert d'IDFM).

        Un seul appel pour les lignes encore inconnues, puis tout vient de la mémoire : le référentiel
        change rarement. En cas d'échec les départs restent affichés, sans couleur.
        """
        departs = [d for v in out.values() if isinstance(v, list) for d in v]
        codes = {line_code(d.get("ligne_id") or "") for d in departs}
        inconnus = sorted(codes - set(self._apparences) - {""})
        if inconnus and self._lignes is not None:
            try:
                self._apparences.update(await self._lignes.apparences(inconnus))
            except ApiError as err:
                _LOGGER.debug("Référentiel des lignes indisponible : %s", err)
        for d in departs:
            if a := self._apparences.get(line_code(d.get("ligne_id") or "")):
                d["ligne"] = a["ligne"]
                d["couleur"] = a["couleur"]
                d["couleur_texte"] = a["couleur_texte"]


class IdfmTraficCoordinator(ComposteurCoordinator):
    source = SRC_IDFM_TRAFIC
    subentry_types = (SUB_LIGNE_IDFM,)

    def target(self, sub: ConfigSubentry) -> str | None:
        return sub.data.get(CONF_LINE_ID) if sub.subentry_type == SUB_LIGNE_IDFM else None

    def __init__(
        self, hass: HomeAssistant, entry: ConfigEntry, minutes: int, client: PrimClient, lignes: IdfmLignesClient | None = None
    ) -> None:
        super().__init__(hass, entry, minutes)
        self.client = client
        self._lignes = lignes
        self._apparences: dict[str, dict[str, str]] = {}  # code de ligne → numéro public, couleurs, réseau, type

    async def _fetch(self, subs: list[ConfigSubentry]) -> dict[str, Any]:
        bulk = await self.client.disruptions_bulk()  # un seul appel pour toutes les lignes
        now = dt_util.now().replace(tzinfo=None)
        out = {s.subentry_id: parse_line_disruptions(bulk, s.data[CONF_LINE_ID], now) for s in subs}
        codes = {line_code(s.data[CONF_LINE_ID]) for s in subs} - set(self._apparences) - {""}
        if codes and self._lignes is not None:
            try:
                self._apparences.update(await self._lignes.apparences(sorted(codes)))
            except ApiError as err:
                _LOGGER.debug("Référentiel des lignes indisponible : %s", err)
        for s in subs:
            if a := self._apparences.get(line_code(s.data[CONF_LINE_ID])):
                d = out[s.subentry_id]
                d["code"] = d.get("code") or a["ligne"]
                d["couleur"], d["couleur_texte"] = a["couleur"], a["couleur_texte"]
                d["reseau"], d["type_ligne"] = a["reseau"], a["type"]
        return out


class IdfmAscenseursCoordinator(ComposteurCoordinator):
    """Pannes d'ascenseur : elles ne figurent que dans les messages de chaque ligne (un appel par ligne suivie)."""

    source = SRC_IDFM_ASCENSEURS
    subentry_types = (SUB_LIGNE_IDFM,)

    def target(self, sub: ConfigSubentry) -> str | None:
        return sub.data.get(CONF_LINE_ID) if sub.subentry_type == SUB_LIGNE_IDFM else None

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry, minutes: int, client: PrimClient) -> None:
        super().__init__(hass, entry, minutes)
        self.client = client

    async def _fetch(self, subs: list[ConfigSubentry]) -> dict[str, Any]:
        out: dict[str, Any] = {}
        now = dt_util.now().replace(tzinfo=None)
        for sub in subs:
            try:
                out[sub.subentry_id] = parse_ascenseurs(await self.client.line_reports(sub.data[CONF_LINE_ID]), now)
            except AuthError:
                raise
            except ApiError as err:
                out[sub.subentry_id] = err
        return out


class SncfCoordinator(ComposteurCoordinator):
    source = SRC_SNCF
    subentry_types = (SUB_TRAJET_SNCF, SUB_GARE_SNCF, SUB_GARE)

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry, minutes: int, client: SncfClient) -> None:
        super().__init__(hass, entry, minutes)
        self.client = client
        # Arrivées par gare (sous-entrée) : à part des départs, gardées si l'API ne répond pas.
        self.arrivees: dict[str, list[dict[str, Any]]] = {}

    def target(self, sub: ConfigSubentry) -> str | None:
        if sub.subentry_type == SUB_GARE:
            return sub.data.get(CONF_SNCF_ID) or None
        if sub.subentry_type == SUB_TRAJET_SNCF:
            return sub.data.get(CONF_FROM)
        return super().target(sub)

    async def _fetch(self, subs: list[ConfigSubentry]) -> dict[str, Any]:
        out: dict[str, Any] = {}
        now = dt_util.now().replace(tzinfo=None, microsecond=0)
        for sub in subs:
            try:
                if sub.subentry_type in (SUB_GARE_SNCF, SUB_GARE):
                    out[sub.subentry_id] = await self.client.departures(
                        self.target(sub), int(sub.data.get(CONF_COUNT, 20))
                    )
                    try:
                        self.arrivees[sub.subentry_id] = await self.client.arrivals(self.target(sub), 0)
                    except AuthError:
                        raise
                    except ApiError:
                        pass  # les arrivées sont un plus : les départs restent affichés
                else:
                    out[sub.subentry_id] = await self._trajet(sub, now)
            except AuthError:
                raise
            except ApiError as err:
                out[sub.subentry_id] = err
        return out

    async def _trajet(self, sub: ConfigSubentry, now: datetime) -> list[dict[str, Any]]:
        """Trains du créneau : aujourd'hui si le créneau n'est pas fini, sinon demain."""
        start = _parse_time(sub.data.get(CONF_START), "00:00:00")
        end = _parse_time(sub.data.get(CONF_END), "23:59:59")
        begin, limit = _creneau(now, start, end)
        when = max(begin, now - timedelta(minutes=10))
        trains = await self.client.journeys(
            sub.data[CONF_FROM], sub.data[CONF_TO], when, int(sub.data.get(CONF_COUNT, 10))
        )
        courants = [t for t in trains if t["depart"] and t["depart"] <= limit.isoformat()]
        return self._avec_passes(sub, courants, now)

    def _avec_passes(self, sub: ConfigSubentry, courants: list[dict[str, Any]], now: datetime) -> list[dict[str, Any]]:
        """Garde les trains déjà partis (en route, ou arrivés depuis moins de 6 h) : l'API ne les renvoie plus.

        Ils servent à montrer « en route » et « déjà arrivés » ; ils vivent dans la mémoire de l'intégration,
        l'enregistreur de Home Assistant ne garde pas les listes de trains.
        """
        vus = {(t["depart_prevu"], t.get("numero")) for t in courants}
        avant = ((self.data or {}).get(sub.subentry_id) or {}).get("donnees") or []
        garde_depuis = (now - timedelta(hours=6)).isoformat()
        passes = [
            t
            for t in avant
            if isinstance(t, dict)
            and t.get("depart")
            and t["depart"] < now.isoformat()
            and (t.get("arrivee") or t["depart"]) >= garde_depuis
            and (t.get("depart_prevu"), t.get("numero")) not in vus
        ]
        return sorted(passes + courants, key=lambda t: t["depart"])


class GaresInfosCoordinator(ComposteurCoordinator):
    """Infos Gares & Connexions (ouvert, sans clé) : ascenseurs, horaires, guichets, services, accessibilité, propreté."""

    source = SRC_GARES_INFOS
    subentry_types = (SUB_GARE_SNCF, SUB_GARE)

    def target(self, sub: ConfigSubentry) -> str | None:
        if sub.subentry_type == SUB_GARE:
            return sub.data.get(CONF_SNCF_ID) or None
        return super().target(sub)

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry, minutes: int, sncf: SncfClient, gc: GaresConnexionsClient) -> None:
        super().__init__(hass, entry, minutes)
        self._sncf = sncf
        self._gc = gc
        self._resolved: dict[str, tuple[list[str], str, str]] = {}  # subentry_id -> (uics, gare_id, trigramme)

    async def _resolve(self, sub: ConfigSubentry) -> tuple[list[str], str, str]:
        """Résout une fois pour toutes les codes UIC, l'identifiant interne et le trigramme.

        On part de la position de l'arrêt : un arrêt IDFM n'a pas de code UIC, et le
        champ « codes_uic » de Gares & Connexions ne se filtre pas partiellement.
        """
        if sub.subentry_id in self._resolved:
            return self._resolved[sub.subentry_id]
        if sub.data.get(CONF_LON) is not None and sub.data.get(CONF_LAT) is not None:
            point = (float(sub.data[CONF_LON]), float(sub.data[CONF_LAT]))  # déjà connue : un appel de moins
        else:
            point = await self._sncf.stop_area_coord(self.target(sub))
        if point is None:
            raise ApiError("position de la gare inconnue")
        found = await self._gc.resolve_point(*point)
        if not found:
            raise ApiError("aucune gare Gares & Connexions à moins de 900 m de cet arrêt")
        gare_id, trigramme, uics = found
        if not uics:
            raise ApiError("gare sans code UIC dans Gares & Connexions")
        self._resolved[sub.subentry_id] = (uics, gare_id, trigramme)
        return self._resolved[sub.subentry_id]

    async def _fetch(self, subs: list[ConfigSubentry]) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for sub in subs:
            try:
                uics, gare_id, trigramme = await self._resolve(sub)
                out[sub.subentry_id] = {
                    "ascenseurs": await self._gc.ascenseurs(gare_id),
                    "horaires": await self._gc.horaires(uics),
                    "guichets": await self._gc.guichets(uics),
                    "services": await self._gc.services(trigramme),
                    "accessibilite": await self._gc.accessibilite(uics),
                    "proprete": await self._gc.proprete(uics),
                }
            except AuthError:
                raise
            except ApiError as err:
                out[sub.subentry_id] = err
        return out


class SncfVoiesCoordinator(DataUpdateCoordinator[dict[str, str]]):
    """Voies annoncées par le flux SNCF temps réel (sans clé). data = {"numéro|UIC": voie}."""

    source = SRC_SNCF_VOIES

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry, session) -> None:
        super().__init__(
            hass,
            _LOGGER,
            config_entry=entry,
            name=f"{DOMAIN}_{self.source}",
            update_interval=timedelta(minutes=2),  # rythme de publication du flux
        )
        self._session = session
        self.last_success: datetime | None = None
        self.refus_429 = 0
        self.last_error: str | None = None
        self.data = {}

    @property
    def subentries(self) -> list[ConfigSubentry]:
        return [
            s
            for s in self.config_entry.subentries.values()
            if s.subentry_type in (SUB_TRAJET_SNCF, SUB_GARE_SNCF)
            or (s.subentry_type == SUB_GARE and s.data.get(CONF_SNCF_ID))
        ]

    async def async_load(self) -> None:
        """Rien à recharger : les voies ne valent que pour l'heure qui vient."""

    async def _async_update_data(self) -> dict[str, str]:
        if not self.subentries:
            return {}
        try:
            raw = await fetch_siri_et(self._session)
            data = await self.hass.async_add_executor_job(parse_siri_platforms, raw)
        except RateLimitError:
            self.refus_429 += 1
            self.last_error = "429"
            return self.data or {}
        except (ApiError, ET.ParseError) as err:
            self.last_error = str(err)
            return self.data or {}
        self.last_error = None
        self.last_success = dt_util.now()
        return data

    async def async_force_refresh(self) -> None:
        await self.async_request_refresh()
