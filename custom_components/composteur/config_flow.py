"""Formulaires : clés d'API, options, et une sous-entrée par gare, ligne ou trajet."""

from __future__ import annotations

import logging

from types import MappingProxyType
from typing import Any

import voluptuous as vol

from homeassistant.config_entries import (
    ConfigEntry,
    ConfigFlow,
    ConfigFlowResult,
    ConfigSubentry,
    ConfigSubentryFlow,
    OptionsFlow,
    SubentryFlowResult,
)
from homeassistant.core import callback
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.selector import (
    BooleanSelector,
    NumberSelector,
    NumberSelectorConfig,
    NumberSelectorMode,
    SelectOptionDict,
    SelectSelector,
    SelectSelectorConfig,
    SelectSelectorMode,
    TextSelector,
    TextSelectorConfig,
    TextSelectorType,
    TimeSelector,
)

from .api import MODES_LIGNE, ApiError, AuthError, IdfmLignesClient, PrimClient, SncfClient
from .matching import completer_sncf, grouper
from .const import (
    CONF_COUNT,
    CONF_END,
    CONF_FROM,
    CONF_FROM_NAME,
    CONF_GARES_INFOS_INTERVAL,
    CONF_IDFM_DEPARTS_INTERVAL,
    CONF_IDFM_ID,
    CONF_IDFM_ASCENSEURS_INTERVAL,
    CONF_IDFM_TRAFIC_INTERVAL,
    CONF_LAT,
    CONF_LINE_ID,
    CONF_LON,
    CONF_NAME,
    CONF_NIGHT_END,
    CONF_NIGHT_PAUSE,
    CONF_NIGHT_START,
    CONF_PRIM_KEY,
    CONF_SNCF_ID,
    CONF_SNCF_DAILY_QUOTA,
    CONF_VOIES,
    CONF_SNCF_INTERVAL,
    CONF_SNCF_KEY,
    CONF_START,
    CONF_STOP_ID,
    CONF_TO,
    CONF_TO_NAME,
    DEFAULT_GARES_INFOS_INTERVAL,
    DEFAULT_IDFM_DEPARTS_INTERVAL,
    DEFAULT_IDFM_ASCENSEURS_INTERVAL,
    DEFAULT_IDFM_TRAFIC_INTERVAL,
    DEFAULT_NIGHT_END,
    DEFAULT_NIGHT_START,
    DEFAULT_SNCF_DAILY_QUOTA,
    DEFAULT_VOIES,
    DEFAULT_SNCF_INTERVAL,
    DOMAIN,
    SUB_GARE,
    SUB_GARE_IDFM,
    SUB_GARE_SNCF,
    SUB_LIGNE_IDFM,
    SUB_TRAJET_SNCF,
)

PASSWORD = TextSelector(TextSelectorConfig(type=TextSelectorType.PASSWORD))
TEXT = TextSelector()
MANUAL = "__manuel__"

_LOGGER = logging.getLogger(__name__)


def _minutes(default: int) -> NumberSelector:
    return NumberSelector(NumberSelectorConfig(min=1, max=60, step=1, unit_of_measurement="min", mode=NumberSelectorMode.BOX))


def _minutes_longues() -> NumberSelector:
    """Pour les sources sans quota (surtout statiques) : intervalle plus large possible."""
    return NumberSelector(NumberSelectorConfig(min=15, max=720, step=15, unit_of_measurement="min", mode=NumberSelectorMode.BOX))


async def _check_keys(hass, prim: str, sncf: str) -> dict[str, str]:
    """Vérifie chaque clé fournie ; renvoie les erreurs par champ."""
    errors: dict[str, str] = {}
    session = async_get_clientsession(hass)
    if not prim and not sncf:
        return {"base": "no_key"}
    if prim:
        try:
            await PrimClient(session, prim).search("Châtelet", "stop_area")
        except AuthError:
            errors[CONF_PRIM_KEY] = "invalid_key"
        except ApiError:
            errors[CONF_PRIM_KEY] = "cannot_connect"
    if sncf:
        try:
            await SncfClient(session, sncf).search("Paris")
        except AuthError:
            errors[CONF_SNCF_KEY] = "invalid_key"
        except ApiError:
            errors[CONF_SNCF_KEY] = "cannot_connect"
    return errors


class ComposteurConfigFlow(ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        await self.async_set_unique_id(DOMAIN)
        self._abort_if_unique_id_configured()
        errors: dict[str, str] = {}
        if user_input is not None:
            prim = (user_input.get(CONF_PRIM_KEY) or "").strip()
            sncf = (user_input.get(CONF_SNCF_KEY) or "").strip()
            errors = await _check_keys(self.hass, prim, sncf)
            if not errors:
                return self.async_create_entry(title="Composteur", data={CONF_PRIM_KEY: prim, CONF_SNCF_KEY: sncf})
        return self.async_show_form(
            step_id="user",
            data_schema=vol.Schema(
                {vol.Optional(CONF_PRIM_KEY): PASSWORD, vol.Optional(CONF_SNCF_KEY): PASSWORD}
            ),
            errors=errors,
        )

    async def async_step_reconfigure(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        entry = self._get_reconfigure_entry()
        errors: dict[str, str] = {}
        if user_input is not None:
            prim = (user_input.get(CONF_PRIM_KEY) or "").strip()
            sncf = (user_input.get(CONF_SNCF_KEY) or "").strip()
            errors = await _check_keys(self.hass, prim, sncf)
            if not errors:
                return self.async_update_reload_and_abort(entry, data={CONF_PRIM_KEY: prim, CONF_SNCF_KEY: sncf})
        return self.async_show_form(
            step_id="reconfigure",
            data_schema=self.add_suggested_values_to_schema(
                vol.Schema({vol.Optional(CONF_PRIM_KEY): PASSWORD, vol.Optional(CONF_SNCF_KEY): PASSWORD}),
                entry.data,
            ),
            errors=errors,
        )

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:
        return ComposteurOptionsFlow()

    @classmethod
    @callback
    def async_get_supported_subentry_types(cls, config_entry: ConfigEntry) -> dict[str, type[ConfigSubentryFlow]]:
        prim = bool(config_entry.data.get(CONF_PRIM_KEY))
        sncf = bool(config_entry.data.get(CONF_SNCF_KEY))
        types: dict[str, type[ConfigSubentryFlow]] = {}
        if prim or sncf:
            types[SUB_GARE] = GareFlow  # un seul ajout, quelles que soient les clés disponibles
        if prim:
            types[SUB_LIGNE_IDFM] = LigneIdfmFlow
        if sncf:
            types[SUB_TRAJET_SNCF] = TrajetSncfFlow
        # Anciens types : seulement tant qu'il en reste, le temps que la fusion en « gare » se fasse.
        existing = {s.subentry_type for s in config_entry.subentries.values()}
        if SUB_GARE_IDFM in existing:
            types[SUB_GARE_IDFM] = GareIdfmFlow
        if SUB_GARE_SNCF in existing:
            types[SUB_GARE_SNCF] = GareSncfFlow
        return types


class ComposteurOptionsFlow(OptionsFlow):
    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            return self.async_create_entry(data=user_input)
        schema = vol.Schema(
            {
                vol.Required(CONF_IDFM_DEPARTS_INTERVAL, default=DEFAULT_IDFM_DEPARTS_INTERVAL): _minutes(3),
                vol.Required(CONF_IDFM_TRAFIC_INTERVAL, default=DEFAULT_IDFM_TRAFIC_INTERVAL): _minutes(5),
                vol.Required(CONF_IDFM_ASCENSEURS_INTERVAL, default=DEFAULT_IDFM_ASCENSEURS_INTERVAL): _minutes(30),
                vol.Required(CONF_SNCF_INTERVAL, default=DEFAULT_SNCF_INTERVAL): _minutes(5),
                vol.Required(CONF_GARES_INFOS_INTERVAL, default=DEFAULT_GARES_INFOS_INTERVAL): _minutes_longues(),
                vol.Required(CONF_SNCF_DAILY_QUOTA, default=DEFAULT_SNCF_DAILY_QUOTA): NumberSelector(
                    NumberSelectorConfig(min=100, max=100000, step=100, mode=NumberSelectorMode.BOX)
                ),
                vol.Required(CONF_VOIES, default=DEFAULT_VOIES): SelectSelector(
                    SelectSelectorConfig(options=["osm", "sncf", "droite"], translation_key="voies_source", mode=SelectSelectorMode.LIST)
                ),
                vol.Required(CONF_NIGHT_PAUSE, default=True): BooleanSelector(),
                vol.Required(CONF_NIGHT_START, default=DEFAULT_NIGHT_START): TimeSelector(),
                vol.Required(CONF_NIGHT_END, default=DEFAULT_NIGHT_END): TimeSelector(),
            }
        )
        return self.async_show_form(
            step_id="init", data_schema=self.add_suggested_values_to_schema(schema, self.config_entry.options)
        )


class GareFlow(ConfigSubentryFlow):
    """Une gare : on tape un nom, on choisit dans une seule liste, et tout le reste suit.

    Les arrêts des deux API sont rapprochés par leur position (voir matching.py) ; la gare
    reçoit les départs IDFM, les départs SNCF avec leur voie et les infos Gares & Connexions
    pour ce qui est disponible avec les clés saisies.
    """

    def __init__(self) -> None:
        self._gares: list[dict[str, Any]] = []

    def _keys(self) -> tuple[str, str]:
        entry = self._get_entry()
        return (
            str(entry.options.get(CONF_PRIM_KEY) or entry.data.get(CONF_PRIM_KEY) or ""),
            str(entry.options.get(CONF_SNCF_KEY) or entry.data.get(CONF_SNCF_KEY) or ""),
        )

    async def _chercher(self, query: str) -> list[dict[str, Any]]:
        prim, sncf = self._keys()
        session = async_get_clientsession(self.hass)
        candidats: list[dict[str, Any]] = []
        echecs = 0
        if sncf:
            try:
                candidats += await SncfClient(session, sncf).places(query)
            except ApiError as err:
                _LOGGER.warning("Recherche SNCF en échec : %s", err)
                echecs += 1
        if prim:
            try:
                candidats += await PrimClient(session, prim).places(query)
            except ApiError as err:
                _LOGGER.warning("Recherche PRIM en échec : %s", err)
                echecs += 1
        if not candidats and echecs:
            raise ApiError("aucune API ne répond")
        if sncf:
            candidats = await completer_sncf(candidats, SncfClient(session, sncf).proches)
        return grouper(candidats)

    def _libelle(self, gare: dict[str, Any]) -> str:
        prim, sncf = self._keys()
        apports = []
        if gare["idfm"] and prim:
            apports.append("IDFM")
        if gare["sncf"] and sncf:
            apports += ["SNCF", "infos gare"]
        return f"{gare['name']} · {' + '.join(apports) or 'aucune source disponible'}"

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> SubentryFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            try:
                self._gares = [g for g in await self._chercher(user_input["recherche"]) if self._utile(g)]
            except ApiError:
                errors["base"] = "cannot_connect"
            else:
                if self._gares:
                    return await self.async_step_choix()
                errors["base"] = "no_result"
        return self.async_show_form(
            step_id="user", data_schema=vol.Schema({vol.Required("recherche"): TEXT}), errors=errors
        )

    def _utile(self, gare: dict[str, Any]) -> bool:
        """Une gare n'est proposée que si au moins une de ses sources est utilisable avec les clés."""
        prim, sncf = self._keys()
        return bool((gare["idfm"] and prim) or (gare["sncf"] and sncf))

    async def async_step_choix(self, user_input: dict[str, Any] | None = None) -> SubentryFlowResult:
        if user_input is not None:
            gare = self._gares[int(user_input["choix"])]
            idfm_id = gare["idfm"]["id"] if gare["idfm"] else ""
            sncf_id = gare["sncf"]["id"] if gare["sncf"] else ""
            uid = f"gare|{sncf_id}|{idfm_id}"
            if any(s.unique_id == uid for s in self._get_entry().subentries.values()):
                return self.async_abort(reason="already_configured")
            return self.async_create_entry(
                title=gare["name"],
                data={
                    CONF_NAME: gare["name"],
                    CONF_IDFM_ID: idfm_id,
                    CONF_SNCF_ID: sncf_id,
                    CONF_LON: gare["lon"],
                    CONF_LAT: gare["lat"],
                    CONF_COUNT: 20,
                },
                unique_id=uid,
            )
        options = [SelectOptionDict(value=str(i), label=self._libelle(g)) for i, g in enumerate(self._gares)]
        return self.async_show_form(
            step_id="choix",
            data_schema=vol.Schema(
                {vol.Required("choix"): SelectSelector(SelectSelectorConfig(options=options, mode=SelectSelectorMode.LIST))}
            ),
        )


class _SearchFlow(ConfigSubentryFlow):
    """Recherche par nom, puis choix dans la liste (ou saisie manuelle de l'identifiant)."""

    id_key = CONF_STOP_ID

    def __init__(self) -> None:
        self._results: list[tuple[str, str]] = []
        self._data: dict[str, Any] = {}

    async def _search(self, query: str) -> list[tuple[str, str]]:
        raise NotImplementedError

    def _prim(self) -> PrimClient:
        return PrimClient(async_get_clientsession(self.hass), self._get_entry().data[CONF_PRIM_KEY])

    def _sncf(self) -> SncfClient:
        return SncfClient(async_get_clientsession(self.hass), self._get_entry().data[CONF_SNCF_KEY])

    async def _run_search(self, step: str, query: str) -> dict[str, str]:
        try:
            self._results = await self._search(query)
        except ApiError:
            return {"base": "cannot_connect"}
        return {} if self._results else {"base": "no_result"}

    def _pick_schema(self, key: str = "choix") -> vol.Schema:
        options = [SelectOptionDict(value=i, label=n) for i, n in self._results]
        options.append(SelectOptionDict(value=MANUAL, label="Saisir l'identifiant à la main"))
        return vol.Schema(
            {
                vol.Required(key): SelectSelector(
                    SelectSelectorConfig(options=options, mode=SelectSelectorMode.LIST)
                )
            }
        )

    def _label(self, value: str) -> str:
        return next((n for i, n in self._results if i == value), value)

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> SubentryFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            if user_input.get("manuel"):
                return await self.async_step_manuel()
            errors = await self._run_search("user", user_input["recherche"])
            if not errors:
                return await self.async_step_choix()
        return self.async_show_form(
            step_id="user",
            data_schema=vol.Schema({vol.Required("recherche"): TEXT, vol.Optional("manuel", default=False): BooleanSelector()}),
            errors=errors,
        )

    async def async_step_choix(self, user_input: dict[str, Any] | None = None) -> SubentryFlowResult:
        if user_input is not None:
            if user_input["choix"] == MANUAL:
                return await self.async_step_manuel()
            return self._finish(user_input["choix"], self._label(user_input["choix"]))
        return self.async_show_form(step_id="choix", data_schema=self._pick_schema())

    async def async_step_manuel(self, user_input: dict[str, Any] | None = None) -> SubentryFlowResult:
        if user_input is not None:
            ident = user_input[self.id_key].strip()
            return self._finish(ident, (user_input.get(CONF_NAME) or ident).strip())
        return self.async_show_form(
            step_id="manuel",
            data_schema=vol.Schema({vol.Required(self.id_key): TEXT, vol.Optional(CONF_NAME): TEXT}),
        )

    def _finish(self, ident: str, name: str) -> SubentryFlowResult:
        for sub in self._get_entry().subentries.values():
            if sub.unique_id == ident:
                return self.async_abort(reason="already_configured")
        return self.async_create_entry(title=name, data={self.id_key: ident, CONF_NAME: name}, unique_id=ident)


class GareIdfmFlow(_SearchFlow):
    async def _search(self, query: str) -> list[tuple[str, str]]:
        return await self._prim().search(query, "stop_area")


class LigneIdfmFlow(ConfigSubentryFlow):
    """Une ligne IDFM : on choisit le mode, puis la ligne dans une liste (le bus se cherche par numéro).

    La liste vient du référentiel officiel des lignes d'Île-de-France Mobilités (sans clé), pas d'une
    recherche par nom : plus besoin de deviner comment s'écrit « RER A » ou « T3a ».
    """

    def __init__(self) -> None:
        self._mode = ""
        self._lignes: list[tuple[str, str]] = []

    def _client(self) -> IdfmLignesClient:
        return IdfmLignesClient(async_get_clientsession(self.hass))

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> SubentryFlowResult:
        if user_input is not None:
            self._mode = user_input["mode"]
            if self._mode == "bus":
                return await self.async_step_bus()
            return await self._lister("")
        options = [SelectOptionDict(value=k, label=v[0]) for k, v in MODES_LIGNE.items()]
        return self.async_show_form(
            step_id="user",
            data_schema=vol.Schema(
                {vol.Required("mode"): SelectSelector(SelectSelectorConfig(options=options, mode=SelectSelectorMode.LIST))}
            ),
        )

    async def async_step_bus(self, user_input: dict[str, Any] | None = None) -> SubentryFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            return await self._lister(user_input["numero"].strip())
        return self.async_show_form(step_id="bus", data_schema=vol.Schema({vol.Required("numero"): TEXT}), errors=errors)

    async def _lister(self, requete: str) -> SubentryFlowResult:
        try:
            self._lignes = await self._client().lignes(self._mode, requete)
        except ApiError:
            return self._erreur("cannot_connect")
        if not self._lignes:
            return self._erreur("no_result")
        return await self.async_step_choix()

    def _erreur(self, code: str) -> SubentryFlowResult:
        step = "bus" if self._mode == "bus" else "user"
        schema = vol.Schema({vol.Required("numero"): TEXT}) if self._mode == "bus" else vol.Schema(
            {
                vol.Required("mode"): SelectSelector(
                    SelectSelectorConfig(
                        options=[SelectOptionDict(value=k, label=v[0]) for k, v in MODES_LIGNE.items()],
                        mode=SelectSelectorMode.LIST,
                    )
                )
            }
        )
        return self.async_show_form(step_id=step, data_schema=schema, errors={"base": code})

    async def async_step_choix(self, user_input: dict[str, Any] | None = None) -> SubentryFlowResult:
        if user_input is not None:
            ident = user_input["choix"]
            name = next((n for i, n in self._lignes if i == ident), ident)
            if any(s.unique_id == ident for s in self._get_entry().subentries.values()):
                return self.async_abort(reason="already_configured")
            return self.async_create_entry(title=name, data={CONF_LINE_ID: ident, CONF_NAME: name}, unique_id=ident)
        options = [SelectOptionDict(value=i, label=n) for i, n in self._lignes]
        return self.async_show_form(
            step_id="choix",
            data_schema=vol.Schema(
                {vol.Required("choix"): SelectSelector(SelectSelectorConfig(options=options, mode=SelectSelectorMode.LIST))}
            ),
        )


class GareSncfFlow(_SearchFlow):
    async def _search(self, query: str) -> list[tuple[str, str]]:
        return await self._sncf().search(query)

    def _finish(self, ident: str, name: str) -> SubentryFlowResult:
        for sub in self._get_entry().subentries.values():
            if sub.unique_id == ident:
                return self.async_abort(reason="already_configured")
        return self.async_create_entry(
            title=name, data={CONF_STOP_ID: ident, CONF_NAME: name, CONF_COUNT: 20}, unique_id=ident
        )


class TrajetSncfFlow(ConfigSubentryFlow):
    """Gare de départ, gare d'arrivée, puis créneau horaire."""

    def __init__(self) -> None:
        self._from: list[tuple[str, str]] = []
        self._to: list[tuple[str, str]] = []

    def _client(self) -> SncfClient:
        return SncfClient(async_get_clientsession(self.hass), self._get_entry().data[CONF_SNCF_KEY])

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> SubentryFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            try:
                client = self._client()
                self._from = await client.search(user_input["depart"])
                self._to = await client.search(user_input["arrivee"])
            except ApiError:
                errors["base"] = "cannot_connect"
            else:
                if not self._from or not self._to:
                    errors["base"] = "no_result"
                else:
                    return await self.async_step_choix()
        return self.async_show_form(
            step_id="user",
            data_schema=vol.Schema({vol.Required("depart"): TEXT, vol.Required("arrivee"): TEXT}),
            errors=errors,
        )

    async def async_step_choix(self, user_input: dict[str, Any] | None = None) -> SubentryFlowResult:
        if user_input is not None:
            fr, to = user_input[CONF_FROM], user_input[CONF_TO]
            fn = next((n for i, n in self._from if i == fr), fr)
            tn = next((n for i, n in self._to if i == to), to)
            start, end = user_input[CONF_START], user_input[CONF_END]
            count = int(user_input.get(CONF_COUNT, 10))
            entry = self._get_entry()

            def trajet(a: str, an: str, b: str, bn: str) -> tuple[str, dict[str, Any], str]:
                return (
                    f"{an} → {bn} ({start[:5]}-{end[:5]})",
                    {
                        CONF_FROM: a,
                        CONF_TO: b,
                        CONF_FROM_NAME: an,
                        CONF_TO_NAME: bn,
                        CONF_START: start,
                        CONF_END: end,
                        CONF_COUNT: count,
                    },
                    f"{a}|{b}|{start}|{end}",
                )

            title, data, uid = trajet(fr, fn, to, tn)
            if any(s.unique_id == uid for s in entry.subentries.values()):
                return self.async_abort(reason="already_configured")
            if user_input.get("retour"):
                # Le retour est un second trajet : on l'ajoute ici, l'aller est créé par le formulaire.
                r_title, r_data, r_uid = trajet(to, tn, fr, fn)
                if not any(s.unique_id == r_uid for s in entry.subentries.values()):
                    self.hass.config_entries.async_add_subentry(
                        entry,
                        ConfigSubentry(
                            data=MappingProxyType(r_data),
                            subentry_type=SUB_TRAJET_SNCF,
                            title=r_title,
                            unique_id=r_uid,
                        ),
                    )
            return self.async_create_entry(title=title, data=data, unique_id=uid)

        def sel(results: list[tuple[str, str]]) -> SelectSelector:
            return SelectSelector(
                SelectSelectorConfig(
                    options=[SelectOptionDict(value=i, label=n) for i, n in results], mode=SelectSelectorMode.DROPDOWN
                )
            )

        return self.async_show_form(
            step_id="choix",
            data_schema=vol.Schema(
                {
                    vol.Required(CONF_FROM, default=self._from[0][0]): sel(self._from),
                    vol.Required(CONF_TO, default=self._to[0][0]): sel(self._to),
                    vol.Required(CONF_START, default="06:00:00"): TimeSelector(),
                    vol.Required(CONF_END, default="23:00:00"): TimeSelector(),
                    vol.Required(CONF_COUNT, default=10): NumberSelector(
                        NumberSelectorConfig(min=1, max=10, step=1, mode=NumberSelectorMode.BOX)
                    ),
                    vol.Optional("retour", default=False): BooleanSelector(),
                }
            ),
        )
