"""Clients des API PRIM (Île-de-France Mobilités) et SNCF (Navitia)."""

from __future__ import annotations

import logging

import asyncio
from datetime import date, datetime, time, timedelta
import html
import re
from typing import Any

import aiohttp

PRIM_BASE = "https://prim.iledefrance-mobilites.fr/marketplace"
SNCF_BASE = "https://api.sncf.com/v1/coverage/sncf"
TIMEOUT = aiohttp.ClientTimeout(total=30)

# Codes de lignes IDFM (C0xxxx) connus, pour classer les départs par mode.
RER = {"C01742", "C01743", "C01727", "C01728", "C01729"}
TRANSILIEN = {"C01730", "C01731", "C01736", "C01737", "C01738", "C01739", "C01740", "C01741", "C01744"}
METRO = {f"C0{n}" for n in range(1371, 1388)}
TRAM = {f"C0{n}" for n in range(1389, 1400)} | {"C01774", "C01795", "C01843", "C01999", "C02317", "C02528"}

_LOGGER = logging.getLogger(__name__)


class ApiError(Exception):
    """Erreur générique d'API."""


class AuthError(ApiError):
    """Clé refusée (401/403)."""


class RateLimitError(ApiError):
    """Quota dépassé (429)."""

    def __init__(self, message: str = "HTTP 429", retry_after: str | None = None) -> None:
        super().__init__(message)
        self.retry_after = retry_after


def _val(x: Any) -> str:
    """Valeur d'un champ SIRI-lite : chaîne, {'value': …} ou liste de ceux-ci."""
    if isinstance(x, list):
        return _val(x[0]) if x else ""
    if isinstance(x, dict):
        return str(x.get("value") or "")
    return str(x or "")


def line_code(ref: str) -> str:
    """Extrait le code C0xxxx d'une référence de ligne IDFM."""
    m = re.search(r"C\d{5}", ref or "")
    return m.group(0) if m else ""


def line_mode(ref: str, operator: str = "", vehicle_mode: str = "") -> str:
    """Mode d'une ligne IDFM : train, rer, metro, tram, bus ou autre."""
    code = line_code(ref)
    if code in RER:
        return "rer"
    if code in TRANSILIEN:
        return "train"
    if code in METRO:
        return "metro"
    if code in TRAM:
        return "tram"
    vm = (vehicle_mode or "").lower()
    for key, mode in (("rail", "train"), ("metro", "metro"), ("tram", "tram"), ("bus", "bus")):
        if key in vm:
            return mode
    if re.search(r"SNCF", operator or "", re.I):
        return "train"
    return "bus" if code else "autre"


def strip_html(text: str) -> str:
    """Texte lisible depuis un message HTML de l'info trafic."""
    text = re.sub(r"<\s*br\s*/?>|</p>|</li>", "\n", text or "", flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    text = html.unescape(text)
    return re.sub(r"\n{3,}", "\n\n", re.sub(r"[ \t]+", " ", text)).strip()


def parse_navitia_dt(value: str | None) -> str | None:
    """« 20261220T091500 » (heure de Paris) → ISO 8601 sans fuseau, ou None."""
    if not value:
        return None
    try:
        return datetime.strptime(value, "%Y%m%dT%H%M%S").isoformat()
    except ValueError:
        return None


class _Client:
    def __init__(self, session: aiohttp.ClientSession) -> None:
        self._session = session

    async def _get(self, url: str, params: Any = None, **kw: Any) -> Any:
        try:
            async with self._session.get(url, params=params, timeout=TIMEOUT, **kw) as resp:
                if resp.status in (401, 403):
                    raise AuthError(f"HTTP {resp.status}")
                if resp.status == 429:
                    raise RateLimitError("HTTP 429", resp.headers.get("Retry-After"))
                if resp.status == 404 and (erreur := await _sans_resultat(resp)):
                    return {"error": erreur}  # 404 « no_solution » : rien à renvoyer ; l'erreur reste lisible pour le journal
                if resp.status >= 400:
                    raise ApiError(f"HTTP {resp.status}")
                return await resp.json(content_type=None)
        except (aiohttp.ClientError, asyncio.TimeoutError, ValueError) as err:
            raise ApiError(str(err) or type(err).__name__) from err


async def _sans_resultat(resp: Any) -> dict[str, Any] | None:
    """Erreur d'une réponse 404 de Navitia qui veut dire « aucun résultat » (et non une vraie erreur)."""
    try:
        payload = await resp.json(content_type=None)
    except (aiohttp.ClientError, ValueError):
        return None
    error = payload.get("error") if isinstance(payload, dict) else None
    if isinstance(error, dict) and error.get("id") in ("no_solution", "unknown_object"):
        return error
    return None


def _coord_of(obj: dict[str, Any]) -> tuple[float | None, float | None]:
    """(lon, lat) d'un objet Navitia : la position est dans le sous-objet « stop_area »."""
    coord = ((obj.get("stop_area") or {}).get("coord")) or obj.get("coord") or {}
    try:
        return float(coord["lon"]), float(coord["lat"])
    except (KeyError, TypeError, ValueError):
        return None, None


def parse_gare_candidates(objects: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Objets Navitia (« places » ou « pt_objects ») → candidats de gare, SNCF et IDFM mélangés.

    La couverture SNCF contient aussi les arrêts IDFM (stop_area:IDFM:N) : on les reconnaît à
    leur identifiant plutôt que de les prendre pour des gares.
    """
    out: list[dict[str, Any]] = []
    for obj in objects:
        oid, name = str(obj.get("id") or ""), str(obj.get("name") or "")
        if not name:
            continue
        lon, lat = _coord_of(obj)
        if m := re.match(r"stop_area:IDFM:(\d+)$", oid):
            out.append(
                {"kind": "idfm", "id": f"STIF:StopArea:SP:{m.group(1)}:", "raw_id": oid, "name": name, "lon": lon, "lat": lat}
            )
        elif oid.startswith("stop_area:"):
            # Les gares SNCF ont des identifiants de formes variées (stop_area:SNCF:…, stop_area:SNC:FR::LMU:…).
            out.append({"kind": "sncf", "id": oid, "raw_id": oid, "name": name, "lon": lon, "lat": lat})
    return out


class PrimClient(_Client):
    """API PRIM : prochains passages, perturbations groupées, recherche Navitia."""

    def __init__(self, session: aiohttp.ClientSession, key: str) -> None:
        super().__init__(session)
        self._headers = {"apikey": key, "Accept": "application/json"}

    async def stop_monitoring(self, stop_id: str) -> list[dict[str, Any]]:
        """Départs à venir d'un arrêt (SIRI-lite), triés par heure."""
        data = await self._get(
            f"{PRIM_BASE}/stop-monitoring", {"MonitoringRef": stop_id}, headers=self._headers
        )
        return parse_stop_monitoring(data)

    async def line_reports(self, line_id: str) -> dict[str, Any]:
        """Messages d'une ligne (Navitia) : c'est là que se trouvent les pannes d'ascenseur, absentes de l'envoi groupé."""
        return await self._get(
            f"{PRIM_BASE}/v2/navitia/line_reports/lines/{line_id}/line_reports",
            {"count": "200"},
            headers=self._headers,
        )

    async def disruptions_bulk(self) -> dict[str, Any]:
        """Toutes les perturbations du réseau en un seul appel."""
        return await self._get(f"{PRIM_BASE}/disruptions_bulk/disruptions/v2", headers=self._headers)

    async def places(self, query: str) -> list[dict[str, Any]]:
        """Arrêts d'Île-de-France correspondant au nom, avec leur position."""
        data = await self._get(
            f"{PRIM_BASE}/v2/navitia/pt_objects",
            [("q", query), ("type[]", "stop_area"), ("count", "20")],
            headers=self._headers,
        )
        brut = data.get("pt_objects") or []
        cands = parse_gare_candidates(brut)
        _LOGGER.warning(
            "Recherche PRIM « %s » : %d résultat(s) bruts %s, %d retenu(s)",
            query,
            len(brut),
            [(o.get("embedded_type"), o.get("id")) for o in brut[:8]],
            len(cands),
        )
        return cands

    async def search(self, query: str, kind: str) -> list[tuple[str, str]]:
        """Recherche d'arrêts (kind='stop_area') ou de lignes (kind='line') : [(id, libellé)]."""
        data = await self._get(
            f"{PRIM_BASE}/v2/navitia/pt_objects",
            [("q", query), ("type[]", kind), ("count", "20")],
            headers=self._headers,
        )
        out: list[tuple[str, str]] = []
        for obj in data.get("pt_objects") or []:
            oid, name = str(obj.get("id") or ""), str(obj.get("name") or "")
            if kind == "stop_area":
                m = re.search(r"stop_area:IDFM:(\d+)", oid)
                if m:
                    out.append((f"STIF:StopArea:SP:{m.group(1)}:", name))
            elif oid.startswith("line:"):
                # « 14 » seul ne dit pas si c'est un métro ou un bus : on ajoute le mode.
                mode = str((((obj.get("line") or {}).get("commercial_mode")) or {}).get("name") or "")
                out.append((oid, f"{mode} {name}".strip() if mode and mode.lower() not in name.lower() else name))
        return out


class Departs(list):
    """Liste de départs, avec le nombre de lignes dont le service est terminé à cet arrêt."""

    fin_service: int = 0


def parse_stop_monitoring(data: dict[str, Any]) -> list[dict[str, Any]]:
    """Réponse SIRI-lite → liste de départs normalisés."""
    deliveries = ((data or {}).get("Siri") or {}).get("ServiceDelivery", {}).get("StopMonitoringDelivery") or []
    visits = (deliveries[0] if deliveries else {}).get("MonitoredStopVisit") or []
    out: list[dict[str, Any]] = Departs()
    out.fin_service = len(
        {
            _val(e.get("LineRef"))
            for e in (deliveries[0] if deliveries else {}).get("ServiceException") or []
            if e.get("ServiceStatus") == "afterLastJourney"
        }
    )
    for v in visits:
        j = v.get("MonitoredVehicleJourney") or {}
        c = j.get("MonitoredCall") or {}
        if c.get("DepartureBoardingActivity") == "noBoarding":
            continue
        expected = c.get("ExpectedDepartureTime") or c.get("ExpectedArrivalTime")
        aimed = c.get("AimedDepartureTime") or c.get("AimedArrivalTime")
        when = expected or aimed
        if not when:
            continue
        ref = _val(j.get("LineRef"))
        out.append(
            {
                "depart": when,
                "prevu": aimed,
                "ligne": _val(j.get("PublishedLineName")) or line_code(ref),
                "ligne_id": ref,
                "mode": line_mode(ref, _val(j.get("OperatorRef")), _val(j.get("VehicleMode"))),
                "destination": _val(j.get("DestinationName")) or _val(c.get("DestinationDisplay")),
                "direction": _val(j.get("DirectionName")),
                "voie": _clean_platform(_val(c.get("DeparturePlatformName"))),
                "statut": str(c.get("DepartureStatus") or ""),
                "mission": _val(j.get("JourneyNote")),
                "numero": _val((j.get("TrainNumbers") or {}).get("TrainNumberRef")),
                "operateur": _val(j.get("OperatorRef")),
                "arret": _val(c.get("StopPointName")),
                "a_quai": c.get("VehicleAtStop") is True,
                "note": _val(c.get("CallNote")),
                "dernier": bool(
                    re.search(r"dernier", _val(c.get("CallNote")), re.I)
                    or j.get("FirstOrLastJourney") == "lastServiceOfDay"
                ),
            }
        )
    out.sort(key=lambda d: d["depart"])
    return out


def _clean_platform(value: str) -> str:
    """Voie annoncée, ou chaîne vide tant qu'elle ne l'est pas (« unknown », « N/A »…)."""
    v = (value or "").strip()
    return "" if v.lower() in {"", "unknown", "n/a", "-", "?"} else v


# Référentiel officiel des lignes d'Île-de-France (données ouvertes, sans clé).
IDFM_LIGNES_URL = (
    "https://data.iledefrance-mobilites.fr/api/explore/v2.1/catalog/datasets/referentiel-des-lignes/records"
)

# Ajout d'une ligne : un mode, puis la ligne dans une liste. « rail » mélange RER, Transilien et TER :
# c'est le sous-mode qui les distingue.
MODES_LIGNE: dict[str, tuple[str, str]] = {
    "metro": ("Métro", "transportmode='metro'"),
    "rer": ("RER", "transportmode='rail' and transportsubmode='local'"),
    "transilien": ("Transilien", "transportmode='rail' and transportsubmode='suburbanRailway'"),
    "tram": ("Tram", "transportmode='tram'"),
    "bus": ("Bus", "transportmode='bus'"),
    "autre": (
        "Autre (TER, navettes, funiculaire, câble)",
        "(transportmode='cableway' or transportmode='funicular' or "
        "(transportmode='rail' and transportsubmode!='local' and transportsubmode!='suburbanRailway'))",
    ),
}


def _cle_naturelle(texte: str) -> list[Any]:
    """Tri « 2, 3, 3B, 10 » plutôt que « 10, 2, 3 »."""
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", texte) if t]


def parse_lignes(rows: list[dict[str, Any]], mode: str, requete: str = "") -> list[tuple[str, str]]:
    """Lignes du référentiel → [(identifiant de ligne, libellé)], triées, sans libellé en double."""
    mode_nom = "" if mode == "autre" else MODES_LIGNE[mode][0]
    items = []
    # Le réseau (« Seine Orly »…) n'est affiché que pour distinguer deux bus de même numéro :
    # « Bus 91 · Seine Orly » faisait croire à une autre ligne que le 91 de Paris.
    nb: dict[str, int] = {}
    for r in rows:
        c = str(r.get("shortname_line") or r.get("name_line") or "").strip()
        nb[c] = nb.get(c, 0) + 1
    for r in rows:
        court = str(r.get("shortname_line") or r.get("name_line") or "").strip()
        if not court or not r.get("id_line"):
            continue
        libelle = f"{mode_nom} {court}".strip()
        if mode == "bus" and r.get("networkname") and nb.get(court, 0) > 1:
            libelle += f" · {r['networkname']}"
        items.append([f"line:IDFM:{r['id_line']}", libelle, court])
    # deux lignes qui s'appellent pareil (les « TER ») : l'identifiant les distingue
    vus: dict[str, int] = {}
    for _, libelle, _ in items:
        vus[libelle] = vus.get(libelle, 0) + 1
    out = [(i, f"{lib} ({i.rsplit(':', 1)[-1]})" if vus[lib] > 1 else lib, court) for i, lib, court in items]
    q = requete.strip().lower()
    out.sort(key=lambda x: (q != x[2].lower(), _cle_naturelle(x[2]), x[1]))
    return [(i, lib) for i, lib, _ in out]


def _hex(value: Any) -> str:
    v = str(value or "").lstrip("#")
    return f"#{v}" if re.fullmatch(r"[0-9a-fA-F]{6}", v) else ""


def _type_ligne(mode: Any, sous_mode: Any) -> str:
    """Nom du mode de transport : « Métro », « Bus », « RER », « Train Transilien »…"""
    m, sm = str(mode or "").lower(), str(sous_mode or "")
    if m == "rail":
        return {"local": "RER", "suburbanRailway": "Train Transilien", "railShuttle": "Navette"}.get(sm, "Train")
    return {"metro": "Métro", "bus": "Bus", "tram": "Tramway", "cableway": "Câble", "funicular": "Funiculaire"}.get(m, m.capitalize())


def parse_apparences(rows: list[dict[str, Any]]) -> dict[str, dict[str, str]]:
    """Lignes du référentiel → {code: {ligne, couleur, couleur_texte}}."""
    out: dict[str, dict[str, str]] = {}
    for r in rows:
        code = str(r.get("id_line") or "").rsplit(":", 1)[-1]
        court = str(r.get("shortname_line") or r.get("name_line") or "").strip()
        if code and court:
            out[code] = {
                "ligne": court,
                "couleur": _hex(r.get("colourweb_hexa")),
                "couleur_texte": _hex(r.get("textcolourweb_hexa")),
                "reseau": str(r.get("networkname") or ""),
                "type": _type_ligne(r.get("transportmode"), r.get("transportsubmode")),
            }
    return out


class IdfmLignesClient(_Client):
    """Référentiel des lignes d'Île-de-France (Île-de-France Mobilités, données ouvertes, sans clé)."""

    async def lignes(self, mode: str, requete: str = "") -> list[tuple[str, str]]:
        where = f"status='active' and {MODES_LIGNE[mode][1]}"
        if requete.strip():
            where += f" and search(shortname_line,'{_q(requete.strip())}')"
        data = await self._get(
            IDFM_LIGNES_URL,
            {
                "where": where,
                "select": "id_line,name_line,shortname_line,transportmode,transportsubmode,networkname",
                "limit": "100",
            },
        )
        return parse_lignes(data.get("results") or [], mode, requete)

    async def apparences(self, codes: list[str]) -> dict[str, dict[str, str]]:
        """Numéro public et couleurs des lignes (codes C0xxxx) : « 91 », fond et texte du pictogramme."""
        if not codes:
            return {}
        liste = ",".join(f"'{_q(c)}'" for c in codes)
        data = await self._get(
            IDFM_LIGNES_URL,
            {
                "where": f"id_line in ({liste})",
                "select": "id_line,shortname_line,name_line,colourweb_hexa,textcolourweb_hexa,networkname,transportmode,transportsubmode",
                "limit": "100",
            },
        )
        return parse_apparences(data.get("results") or [])


def parse_line_disruptions(bulk: dict[str, Any], line_id: str, now: datetime) -> dict[str, Any]:
    """Perturbations d'une ligne depuis la réponse groupée."""
    by_id = {d.get("id"): d for d in bulk.get("disruptions") or []}
    line = next((ln for ln in bulk.get("lines") or [] if ln.get("id") == line_id), None)
    ids: list[str] = []
    stops: dict[str, set[str]] = {}
    for obj in (line or {}).get("impactedObjects") or []:
        for did in obj.get("disruptionIds") or []:
            if did not in ids:
                ids.append(did)
            if obj.get("type") == "stop_area" and obj.get("name"):
                stops.setdefault(did, set()).add(str(obj["name"]))
    items: list[dict[str, Any]] = []
    for did in ids:
        d = by_id.get(did)
        if not d:
            continue
        periods = d.get("applicationPeriods") or []
        begin_end = [(parse_navitia_dt(p.get("begin")), parse_navitia_dt(p.get("end"))) for p in periods]
        current = next(((b, e) for b, e in begin_end if b and e and b <= now.isoformat() <= e), None)
        future = sorted((b, e) for b, e in begin_end if b and b > now.isoformat())
        if not current and not future:
            continue
        b, e = current or future[0]
        # Toutes les périodes non terminées (travaux « chaque week-end », de nuit…), pour le calendrier
        periodes = [
            {"debut": pb, "fin": pe}
            for pb, pe in sorted(begin_end)
            if pb and pe and pe >= now.isoformat()
        ][:62]
        tags = list(d.get("tags") or [])
        items.append(
            {
                "id": did,
                "titre": strip_html(d.get("title") or ""),
                "message": strip_html(d.get("message") or ""),
                "cause": d.get("cause") or "",
                "severite": d.get("severity") or "",
                "tags": tags,
                "ascenseur": "Ascenseur" in tags,
                "debut": b,
                "fin": e,
                "periodes": periodes,
                "en_cours": current is not None,
                "arrets": sorted(stops.get(did, ())),
                "maj": parse_navitia_dt(d.get("lastUpdate")),
            }
        )
    items.sort(key=lambda x: (not x["en_cours"], x["debut"] or ""))
    return {
        "nom": (line or {}).get("name") or "",
        "code": (line or {}).get("shortName") or "",
        "mode": (line or {}).get("mode") or "",
        "perturbations": items,
    }


def _navitia_iso(value: Any) -> str:
    """« 20261009T062228 » → « 2026-10-09T06:22:28 »."""
    return parse_navitia_dt(value) or ""


def parse_ascenseurs(data: dict[str, Any], now: datetime) -> list[dict[str, Any]]:
    """Pannes d'ascenseur des messages d'une ligne : une entrée par déclaration (la date de début sert à l'ancienneté)."""
    out: list[dict[str, Any]] = []
    vus: set[tuple[str, ...]] = set()
    today = now.date().isoformat()
    for d in data.get("disruptions") or []:
        if "Ascenseur" not in (d.get("tags") or []):
            continue
        periode = (d.get("application_periods") or [{}])[0]
        debut, fin = _navitia_iso(periode.get("begin")), _navitia_iso(periode.get("end"))
        if fin and fin < now.isoformat():
            continue
        web = next(
            (m for m in d.get("messages") or [] if "web" in ((m.get("channel") or {}).get("types") or [])), None
        )
        if not web:
            continue
        texte = str(web.get("text") or "")
        if (jusqu := re.search(r"jusqu'au (\d{4}-\d{2}-\d{2})", texte)) and jusqu.group(1) < today:
            continue
        morceaux = texte.split(" Panne de l'ascenseur situé ")
        pt = next((o.get("pt_object") for o in d.get("impacted_objects") or [] if o.get("pt_object")), None) or {}
        station = re.sub(r"\s*\([^)]*\)\s*$", "", str(pt.get("name") or ""))
        if not station:
            station = morceaux[0] if morceaux[0] != morceaux[0].upper() else morceaux[0].title()
        reste = re.sub(r",?\s*jusqu'au \d{4}-\d{2}-\d{2}", "", morceaux[1] if len(morceaux) > 1 else "Emplacement non précisé")
        direction = ""
        if m := re.match(r"^(.*?),\s*direction\s+(.*)$", reste):
            reste, direction = m.group(1), m.group(2)
        ref = str(d.get("reference") or "")
        source = (
            "Gares & Connexions"
            if re.match("GARES_CONNEXIONS", ref, re.I)
            else "RATP" if re.search("RATP", ref, re.I) else "SNCF" if re.search("SNCF", ref, re.I) else ""
        )
        cle = (str(pt.get("id") or station), reste, direction, debut)
        if cle in vus:
            continue
        vus.add(cle)
        out.append(
            {
                "station": station,
                "emplacement": reste.replace(" <> ", " ↔ "),
                "direction": direction,
                "debut": debut,
                "fin": fin,
                "source": source,
                "arret_id": str(pt.get("id") or ""),
            }
        )
    out.sort(key=lambda x: (x["station"], x["emplacement"], x["debut"]))
    return out


class SncfClient(_Client):
    """API SNCF (Navitia, toute la France)."""

    def __init__(self, session: aiohttp.ClientSession, key: str, quota: Any = None) -> None:
        super().__init__(session)
        self._auth = aiohttp.BasicAuth(key, "")
        self.quota = quota  # ApiQuota : compte chaque requête et se met en pause sur un 429

    async def _get(self, url: str, params: Any = None, **kw: Any) -> Any:
        if self.quota is not None:
            self.quota.acquerir()
        try:
            return await super()._get(url, params, **kw)
        except RateLimitError as err:
            if self.quota is not None:
                self.quota.pause(err.retry_after)
            raise

    async def places(self, query: str) -> list[dict[str, Any]]:
        """Gares SNCF et arrêts IDFM correspondant au nom, avec leur position."""
        data = await self._get(
            f"{SNCF_BASE}/places", [("q", query), ("type[]", "stop_area"), ("count", "20")], auth=self._auth
        )
        brut = data.get("places") or []
        cands = parse_gare_candidates(brut)
        for c in cands:
            c["via"] = "sncf"  # trouvé par la couverture SNCF : son identifiant y est valable aussi
        _LOGGER.warning(
            "Recherche SNCF « %s » : %d résultat(s) bruts %s, %d retenu(s)",
            query,
            len(brut),
            [(o.get("embedded_type"), o.get("id")) for o in brut[:8]],
            len(cands),
        )
        return cands

    async def proches(self, lon: float, lat: float) -> list[dict[str, Any]]:
        """Arrêts de la couverture SNCF autour d'un point (la recherche par nom ne renvoie parfois
        que l'arrêt IDFM d'une gare, par exemple Paris Gare de Lyon)."""
        data = await self._get(
            f"{SNCF_BASE}/coord/{lon};{lat}/places_nearby",
            [("type[]", "stop_area"), ("distance", "800"), ("count", "20")],
            auth=self._auth,
        )
        brut = data.get("places_nearby") or []
        cands = parse_gare_candidates(brut)
        _LOGGER.warning(
            "Arrêts SNCF autour de %s,%s : %s", lon, lat, [(o.get("id"), o.get("name")) for o in brut[:10]]
        )
        return cands

    async def search(self, query: str) -> list[tuple[str, str]]:
        """Tous les arrêts de la couverture SNCF : un trajet peut partir d'un arrêt à identifiant IDFM
        (Dreux, par exemple), le filtre trop strict de la 1.1.1 les écartait."""
        return [(c["raw_id"], c["name"]) for c in await self.places(query)]

    async def journeys(self, from_id: str, to_id: str, when: datetime, count: int) -> list[dict[str, Any]]:
        """Trains directs ou avec correspondance à partir de « when »."""
        data = await self._get(
            f"{SNCF_BASE}/journeys",
            {
                "from": from_id,
                "to": to_id,
                "datetime": when.strftime("%Y%m%dT%H%M%S"),
                "count": str(count),
                "min_nb_journeys": str(count),
                "data_freshness": "realtime",
            },
            auth=self._auth,
        )
        disruptions = {d.get("id"): d for d in data.get("disruptions") or []}
        out = []
        for jn in data.get("journeys") or []:
            pt = [s for s in jn.get("sections") or [] if s.get("type") == "public_transport"]
            if not pt:
                continue
            first, last = pt[0], pt[-1]
            uic = _uic((first.get("from") or {}).get("stop_point"))
            uic_arrivee = _uic((last.get("to") or {}).get("stop_point"))
            info = first.get("display_informations") or {}
            dep = parse_navitia_dt(first.get("departure_date_time"))
            base_dep = parse_navitia_dt(first.get("base_departure_date_time")) or dep
            arr = parse_navitia_dt(last.get("arrival_date_time"))
            base_arr = parse_navitia_dt(last.get("base_arrival_date_time")) or arr
            msgs, status = [], jn.get("status") or ""
            effet = cause = ""
            for link in jn.get("links") or []:
                d = disruptions.get(link.get("id"))
                if d and link.get("type") == "disruption":
                    status = (d.get("severity") or {}).get("effect") or status
                    effet = (d.get("severity") or {}).get("effect") or effet
                    cause = str(d.get("cause") or d.get("category") or cause)
                    msgs += [strip_html(m.get("text") or "") for m in d.get("messages") or []]
            out.append(
                {
                    "depart": dep,
                    "depart_prevu": base_dep,
                    "arrivee": arr,
                    "arrivee_prevue": base_arr,
                    "retard": _minutes(base_dep, dep),
                    "retard_arrivee": _minutes(base_arr, arr),
                    "duree": int(jn.get("duration") or 0) // 60,
                    "correspondances": max(len(pt) - 1, 0),
                    "numero": _train_number(info),
                    "voie": "",
                    "uic": uic,
                    "uic_arrivee": uic_arrivee,
                    "voie_arrivee": "",
                    "arrets_intermediaires": _arrets_intermediaires(pt),
                    "mode": str(info.get("commercial_mode") or ""),
                    "direction": str(info.get("direction") or ""),
                    "statut": _status_fr(status),
                    "effet": str(effet),
                    "cause": cause,
                    "messages": [m for m in dict.fromkeys(msgs) if m],
                }
            )
        return out

    async def stop_area_uic(self, stop_id: str) -> str:
        """Code UIC (8 chiffres) d'une gare SNCF, depuis son identifiant Navitia."""
        data = await self._get(f"{SNCF_BASE}/stop_areas/{stop_id}", auth=self._auth)
        areas = data.get("stop_areas") or []
        return _uic(areas[0]) if areas else ""

    async def stop_area_coord(self, stop_id: str) -> tuple[float, float] | None:
        """(longitude, latitude) d'un arrêt Navitia, SNCF ou IDFM."""
        data = await self._get(f"{SNCF_BASE}/stop_areas/{stop_id}", auth=self._auth)
        areas = data.get("stop_areas") or []
        coord = (areas[0].get("coord") or {}) if areas else {}
        try:
            return float(coord["lon"]), float(coord["lat"])
        except (KeyError, TypeError, ValueError):
            return None

    async def departures(self, stop_id: str, count: int) -> list[dict[str, Any]]:
        data = await self._get(
            f"{SNCF_BASE}/stop_areas/{stop_id}/departures",
            {"count": str(max(count, SNCF_MIN_COUNT)), "data_freshness": "realtime"},
            auth=self._auth,
        )
        # Métro, tram et bus sont déjà dans les départs IDFM : ils ne doivent pas remplir la fenêtre.
        return [d for d in parse_departures(data) if not _MODE_URBAIN.search(str(d.get("mode") or ""))]


    async def _id_arret(self, nom: str) -> str:
        """Identifiant Navitia d'une gare à partir de son nom (la mieux classée de la couverture SNCF)."""
        try:
            cands = await self.places(nom)
        except ApiError:
            return ""
        cands.sort(key=lambda c: not str(c.get("raw_id") or "").startswith("stop_area:SNC"))
        return str(cands[0].get("raw_id") or "") if cands else ""

    async def _trouver_train(
        self, numero: str, jour: date, noms: list[tuple[str, str]], arrets: list[str]
    ) -> tuple[str, dict[str, Any], dict[str, Any]] | None:
        """Retrouve un train par son numéro dans les arrivées/départs d'une gare : (id du trajet, réponse, élément d'horaire du train).

        Le numéro n'est pas filtrable directement : on le cherche dans les horaires de la gare d'arrivée,
        de départ, puis des gares suivies.
        """
        cibles: list[tuple[str, str]] = []
        for nom, genre in noms:
            if nom and (ident := await self._id_arret(nom)):
                cibles.append((ident, genre))
        for ident in arrets:
            cibles += [(ident, "arrivals"), (ident, "departures")]
        vus: set[tuple[str, str]] = set()
        for ident, genre in cibles[:8]:
            if (ident, genre) in vus:
                continue
            vus.add((ident, genre))
            data = await self._get(
                f"{SNCF_BASE}/stop_areas/{ident}/{genre}",
                {
                    "from_datetime": f"{jour:%Y%m%d}T000000",
                    "duration": "172800",
                    "count": "600",
                    "data_freshness": "realtime",
                },
                auth=self._auth,
            )
            for item in data.get(genre) or []:
                if _train_number(item.get("display_informations") or {}) != numero:
                    continue
                if vj := _lien_trajet(item):
                    return vj, data, item
                _LOGGER.warning(
                    "Suivi train %s : trouvé à %s mais sans lien vers le trajet (clés : %s, liens : %s)",
                    numero, ident, sorted(item), str(item.get("links"))[:300],
                )
        return None

    async def train(
        self, numero: str, jour: date, depuis: str = "", vers: str = "", arrets: list[str] | None = None
    ) -> dict[str, Any] | None:
        """Suivi d'un train par son numéro : tous ses arrêts, heures prévues et réelles, retard.

        Le train est retrouvé dans les horaires des gares (arrivée, départ, gares suivies), puis son trajet
        complet est lu en temps réel et en horaire de base ; le retard est la différence, arrêt par arrêt,
        complétée par les perturbations de l'API.
        """
        trouve = await self._trouver_train(numero, jour, [(vers, "arrivals"), (depuis, "departures")], arrets or [])
        if trouve is None:
            _LOGGER.warning("Suivi train %s : introuvable dans les horaires des gares (%s, %s)", numero, depuis, vers)
            return None
        vj_id, contexte, item = trouve
        url = f"{SNCF_BASE}/vehicle_journeys/{vj_id}"
        reel = await self._get(url, {"data_freshness": "realtime", "depth": "2"}, auth=self._auth)
        try:
            base = await self._get(url, {"data_freshness": "base_schedule", "depth": "2"}, auth=self._auth)
        except ApiError:
            base = {}
        # Les perturbations de la réponse concernent tous les trains de la gare : seules celles de CE train comptent.
        siennes = _ids_perturbations(item) | _ids_perturbations(reel.get("vehicle_journeys"))
        toutes = (reel.get("disruptions") or []) + (contexte.get("disruptions") or [])
        gardees = [d for d in toutes if d.get("id") in siennes or d.get("disruption_id") in siennes]
        if not gardees and not siennes:
            gardees = reel.get("disruptions") or []
        reel = {**reel, "disruptions": gardees}
        suivi = parse_train(numero, jour, reel, base or reel)
        if suivi is None:
            _LOGGER.warning("Suivi train %s : trajet %s illisible (réponse : %s)", numero, vj_id, str(reel)[:300])
        return suivi


def _ids_perturbations(obj: Any) -> set[str]:
    """Identifiants des perturbations liées à un élément d'horaire Navitia."""
    out: set[str] = set()
    if isinstance(obj, dict):
        if obj.get("type") == "disruption" and obj.get("id"):
            out.add(str(obj["id"]))
        for v in obj.values():
            out |= _ids_perturbations(v)
    elif isinstance(obj, list):
        for v in obj:
            out |= _ids_perturbations(v)
    return out


def _lien_trajet(obj: Any) -> str:
    """Identifiant du trajet (vehicle_journey) lié à un élément d'horaire Navitia, où qu'il soit."""
    if isinstance(obj, dict):
        if obj.get("type") == "vehicle_journey" and obj.get("id"):
            return str(obj["id"])
        for v in obj.values():
            if found := _lien_trajet(v):
                return found
    elif isinstance(obj, list):
        for v in obj:
            if found := _lien_trajet(v):
                return found
    return ""


# Les départs d'une gare mélangent métro, RER, Transilien et grandes lignes : avec peu de départs,
# les grandes lignes sont noyées. On en demande toujours au moins autant que l'ancien capteur REST.
SNCF_MIN_COUNT = 300
_MODE_URBAIN = re.compile(r"m[ée]tro|tram|bus|navette|funic|c[âa]ble", re.I)

_EFFETS_REELS = {
    "NO_SERVICE", "REDUCED_SERVICE", "SIGNIFICANT_DELAYS", "DETOUR", "MODIFIED_SERVICE", "STOP_MOVED", "ADDITIONAL_SERVICE",
}


def _perturbation(raw: dict[str, Any]) -> dict[str, Any]:
    """Perturbation Navitia → {id, statut, effet, nom, cause, messages, reel}."""
    effet = str((raw.get("severity") or {}).get("effect") or "").upper()
    messages = [strip_html(str(m.get("text") or "")) for m in raw.get("messages") or []]
    messages = [m for m in dict.fromkeys(messages) if m]
    statut = str(raw.get("status") or "")
    # « réelle » : un effet connu, ou une information avec un texte ; ni passée ni future
    reel = statut.lower() not in {"past", "future"} and (
        effet in _EFFETS_REELS or (effet == "OTHER_EFFECT" and bool(messages))
    )
    periode = ((raw.get("application_periods") or [None])[0]) or {}
    arrets = []
    for obj in raw.get("impacted_objects") or []:
        for st in obj.get("impacted_stops") or []:
            effet_arret = str(st.get("stop_time_effect") or "").lower()
            if not effet_arret or effet_arret == "unchanged":
                continue
            arrets.append(
                {
                    "nom": str((st.get("stop_point") or {}).get("name") or ""),
                    "effet": effet_arret,
                    "prevu": str(st.get("base_departure_time") or st.get("base_arrival_time") or ""),
                    "modifie": str(st.get("amended_departure_time") or st.get("amended_arrival_time") or ""),
                    "cause": str(st.get("cause") or ""),
                }
            )
    return {
        "id": str(raw.get("id") or raw.get("disruption_id") or ""),
        "statut": statut,
        "effet": effet,
        "nom": str((raw.get("severity") or {}).get("name") or ""),
        "cause": str(raw.get("cause") or raw.get("category") or ""),
        "messages": messages,
        "debut": str(periode.get("begin") or ""),
        "fin": str(periode.get("end") or ""),
        "maj": str(raw.get("updated_at") or ""),
        "arrets": arrets[:8],
        "reel": reel,
    }


def parse_departures(data: dict[str, Any]) -> list[dict[str, Any]]:
    """Réponse Navitia « departures » → départs normalisés, avec les détails que l'API fournit."""
    perturbations = {}
    for raw in data.get("disruptions") or []:
        p = _perturbation(raw)
        if p["id"]:
            perturbations[p["id"]] = p
    out = []
    for d in data.get("departures") or []:
        sdt = d.get("stop_date_time") or {}
        info = d.get("display_informations") or {}
        stop = d.get("stop_point") or {}
        dep = parse_navitia_dt(sdt.get("departure_date_time"))
        base = parse_navitia_dt(sdt.get("base_departure_date_time")) or dep
        adds = [str(x) for x in sdt.get("additional_informations") or []]
        liens = [
            perturbations[link["id"]]
            for link in info.get("links") or []
            if link.get("type") == "disruption" or link.get("rel") == "disruptions"
            if link.get("id") in perturbations
        ]
        modes = ((d.get("route") or {}).get("physical_modes") or [{}])[0]
        co2 = (modes.get("co2_emission_rate") or {}).get("value")
        nom = str(info.get("name") or "")
        direction = str(info.get("direction") or "")
        reseau = str(info.get("network") or "")
        out.append(
            {
                "depart": dep,
                "depart_prevu": base,
                "retard": _minutes(base, dep),
                "numero": _train_number(info),
                "voie": _clean_platform(str(sdt.get("platform") or stop.get("platform_code") or "")),
                "uic": _uic(stop),
                "mode": str(info.get("commercial_mode") or ""),
                "ligne": str(info.get("code") or info.get("label") or ""),
                "destination": direction.split(" (")[0],
                "statut": _status_fr(str(sdt.get("data_freshness") or "")),
                "annule": any(re.search("deleted", a, re.I) for a in adds),
                "fraicheur": str(sdt.get("data_freshness") or ""),
                "hall": str(stop.get("name") or ""),
                "reseau": "" if reseau.lower() == "default network" else reseau,
                "nom": nom if nom.upper() != direction.upper() else "",
                "velo": "has_bike_accepted" in (info.get("equipments") or []),
                "co2": float(co2) if co2 else 0,
                "perturbation": any(p["reel"] for p in liens),
                "perturbations": [p for p in liens if p["reel"]],
            }
        )
    return out


def _iso(d: datetime | None) -> str | None:
    return d.isoformat() if d else None


def _horaires(vj: dict[str, Any], jour: date) -> list[dict[str, Any]]:
    """Arrêts d'un trajet Navitia avec de vraies dates (les heures « HHMMSS » repassent minuit)."""
    out: list[dict[str, Any]] = []
    jours, precedent = 0, ""

    def _dt(h: str, decalage: int) -> datetime | None:
        if len(h) < 6 or not h[:6].isdigit():
            return None
        return datetime.combine(jour + timedelta(days=decalage + int(h[:2]) // 24), time(int(h[:2]) % 24, int(h[2:4]), int(h[4:6])))

    for st in vj.get("stop_times") or []:
        point = st.get("stop_point") or {}
        dates = []
        for h in (str(st.get("arrival_time") or ""), str(st.get("departure_time") or "")):
            if h and precedent and h < precedent:
                jours += 1
            if h:
                precedent = h
            dates.append(_dt(h, jours))
        out.append(
            {
                "id": str(point.get("id") or ""),
                "nom": str(point.get("name") or (point.get("stop_area") or {}).get("name") or ""),
                "uic": _uic(point),
                "lon": _coord(point, "lon"),
                "lat": _coord(point, "lat"),
                "arrivee": dates[0],
                "depart": dates[1],
            }
        )
    return out


def parse_train(numero: str, jour: date, reel: dict[str, Any], base: dict[str, Any]) -> dict[str, Any] | None:
    """Réponses Navitia « vehicle_journeys » (temps réel + horaire de base) → suivi d'un train."""
    vjs = reel.get("vehicle_journeys") or []
    if not vjs:
        return None
    vj = vjs[0]
    arrets_reel = _horaires(vj, jour)
    prevus = {}
    for b in base.get("vehicle_journeys") or []:
        if b.get("id") == vj.get("id") or not prevus:
            prevus = {a["id"]: a for a in _horaires(b, jour)}
            if b.get("id") == vj.get("id"):
                break
    arrets = []
    for a in arrets_reel:
        p = prevus.get(a["id"], a)
        arrets.append(
            {
                "nom": a["nom"],
                "uic": a["uic"],
                "lon": a.get("lon"),
                "lat": a.get("lat"),
                "arrivee_prevue": p["arrivee"].isoformat() if p["arrivee"] else "",
                "arrivee": a["arrivee"].isoformat() if a["arrivee"] else "",
                "depart_prevu": p["depart"].isoformat() if p["depart"] else "",
                "depart": a["depart"].isoformat() if a["depart"] else "",
                "retard": _minutes(_iso(p["arrivee"] or p["depart"]), _iso(a["arrivee"] or a["depart"])),
            }
        )
    perturbations = [_perturbation(d) for d in reel.get("disruptions") or []]
    reelles = [p for p in perturbations if p["reel"]]
    # Le retard annoncé par une perturbation (arrêt par arrêt) complète la différence des horaires.
    for p in reelles:
        for st in p["arrets"]:
            for a in arrets:
                if a["nom"] == st["nom"] and not a["retard"] and len(st["prevu"]) >= 4 and len(st["modifie"]) >= 4:
                    a["retard"] = (int(st["modifie"][:2]) * 60 + int(st["modifie"][2:4])) - (
                        int(st["prevu"][:2]) * 60 + int(st["prevu"][2:4])
                    )
                    if a["retard"] < -720:
                        a["retard"] += 1440
    infos = vj.get("display_informations") or {}
    return {
        "numero": numero,
        "jour": jour.isoformat(),
        "mode": str((infos.get("commercial_mode")) or ""),
        "arrets": arrets,
        "retard_arrivee": arrets[-1]["retard"] if arrets else 0,
        "retard_max": max((a["retard"] for a in arrets), default=0),
        "annule": any(p["effet"] == "NO_SERVICE" for p in reelles),
        "perturbations": reelles,
        "messages": [m for p in reelles for m in p["messages"]][:5],
    }


def _coord(stop: dict[str, Any] | None, key: str) -> float | None:
    """Longitude ou latitude d'un stop_point Navitia (coord, sinon celle de sa gare)."""
    for c in ((stop or {}).get("coord"), ((stop or {}).get("stop_area") or {}).get("coord")):
        try:
            return round(float((c or {})[key]), 6)
        except (KeyError, TypeError, ValueError):
            continue
    return None


def _uic(stop: dict[str, Any] | None) -> str:
    """Code UIC à 8 chiffres d'un stop_point Navitia (codes[type=UIC])."""
    for code in (stop or {}).get("codes") or []:
        if code.get("type") == "UIC":
            return str(code.get("value") or "")[-8:]
    return ""


def _arrets_intermediaires(sections: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Arrêts entre la montée et la descente de chaque section : nom, heure réelle et heure prévue."""
    out: list[dict[str, Any]] = []
    for sec in sections:
        stops = sec.get("stop_date_times") or []
        for st in stops[1:-1]:
            nom = str((st.get("stop_point") or {}).get("name") or "")
            heure = parse_navitia_dt(st.get("arrival_date_time") or st.get("departure_date_time"))
            if not nom or not heure:
                continue
            prevue = parse_navitia_dt(st.get("base_arrival_date_time") or st.get("base_departure_date_time")) or heure
            out.append({"nom": nom, "heure": heure, "prevue": prevue})
    return out


def _train_number(info: dict[str, Any]) -> str:
    """Numéro de train : trip_short_name, sinon headsign s'il est numérique."""
    num = str(info.get("trip_short_name") or "").strip()
    head = str(info.get("headsign") or "").strip()
    return num or (head if head.isdigit() else "")


def _minutes(base: str | None, real: str | None) -> int:
    if not base or not real:
        return 0
    try:
        return round((datetime.fromisoformat(real) - datetime.fromisoformat(base)).total_seconds() / 60)
    except ValueError:
        return 0


_STATUS = {
    "NO_SERVICE": "supprimé",
    "REDUCED_SERVICE": "service réduit",
    "SIGNIFICANT_DELAYS": "retardé",
    "DETOUR": "détourné",
    "ADDITIONAL_SERVICE": "train supplémentaire",
    "MODIFIED_SERVICE": "modifié",
    "OTHER_EFFECT": "information",
    "UNKNOWN_EFFECT": "information",
    "STOP_MOVED": "arrêt déplacé",
    "realtime": "temps réel",
    "base_schedule": "théorique",
}


def _status_fr(value: str) -> str:
    return _STATUS.get(value, "à l'heure" if not value else value.lower())


SIRI_ET_URL = "https://proxy.transport.data.gouv.fr/resource/sncf-siri-lite-estimated-timetable"
_SIRI = "{http://www.siri.org.uk/siri}"


async def fetch_siri_et(session: aiohttp.ClientSession) -> bytes:
    """Flux SNCF temps réel (TGV, IC, TER, 60 prochaines minutes, ~12 Mo, sans clé)."""
    try:
        async with session.get(SIRI_ET_URL, timeout=aiohttp.ClientTimeout(total=120)) as resp:
            if resp.status == 429:
                raise RateLimitError("HTTP 429")
            if resp.status >= 400:
                raise ApiError(f"HTTP {resp.status}")
            return await resp.read()
    except (aiohttp.ClientError, asyncio.TimeoutError) as err:
        raise ApiError(str(err) or type(err).__name__) from err


def parse_siri_platforms(raw: bytes) -> dict[str, str]:
    """Voies annoncées : {"<numéro>|<UIC>": voie, "<numéro>|<UIC>|arrivee": voie d'arrivée}. À lancer hors de la boucle (CPU)."""
    import io
    import xml.etree.ElementTree as ET

    out: dict[str, str] = {}
    numbers: list[str] = []
    for event, el in ET.iterparse(io.BytesIO(raw), events=("start", "end")):
        tag = el.tag
        if event == "start":
            if tag == f"{_SIRI}EstimatedVehicleJourney":
                numbers = []
            continue
        if tag == f"{_SIRI}TrainNumberRef" and el.text:
            numbers.append(el.text.strip())
        elif tag == f"{_SIRI}EstimatedCall":
            voie = _clean_platform(
                el.findtext(f"{_SIRI}DeparturePlatformName") or el.findtext(f"{_SIRI}ArrivalPlatformName") or ""
            )
            arrivee = _clean_platform(el.findtext(f"{_SIRI}ArrivalPlatformName") or "")
            uic = (el.findtext(f"{_SIRI}StopPointRef") or "").rsplit(":", 1)[-1][-8:]
            if uic:
                for num in numbers:
                    if voie:
                        out[f"{num}|{uic}"] = voie
                    if arrivee:
                        out[f"{num}|{uic}|arrivee"] = arrivee  # voie d'arrivée, distincte de celle du départ
            el.clear()
        elif tag == f"{_SIRI}EstimatedVehicleJourney":
            el.clear()
    return out


GC_BASE = "https://ressources.data.sncf.com/api/explore/v2.1/catalog/datasets"


def _in(field: str, values: list[str], prefixe: str = "") -> str:
    """« champ in ('a','b') » : seule forme fiable, le champ codes_uic étant multivalué."""
    return f"{field} in ({', '.join(chr(39) + prefixe + _q(v) + chr(39) for v in values)})"


def _q(value: str) -> str:
    """Échappe une valeur pour une clause `where` ODSQL (apostrophes doublées)."""
    return value.replace("'", "''")


class GaresConnexionsClient(_Client):
    """Données ouvertes Gares & Connexions (ressources.data.sncf.com, sans clé)."""

    async def _records(self, dataset: str, where: str, limit: int = 20, order_by: str | None = None) -> list[dict[str, Any]]:
        params: dict[str, str] = {"where": where, "limit": str(limit)}
        if order_by:
            params["order_by"] = order_by
        data = await self._get(f"{GC_BASE}/{dataset}/records", params)
        return data.get("results") or []

    async def resolve_point(self, lon: float, lat: float) -> tuple[str, str, list[str]] | None:
        """(identifiant interne, trigramme, codes UIC) de la gare la plus proche d'un point.

        On passe par la position et non par le code UIC : « codes_uic » est un champ
        multivalué (« 87686030;87686006 ») que l'API ne sait pas filtrer partiellement,
        et un arrêt IDFM n'a de toute façon pas de code UIC.
        """
        rows = await self._records(
            "gares-de-voyageurs",
            f"within_distance(position_geographique, geom'POINT({lon} {lat})', 900m)",
            limit=1,
            order_by=f"distance(position_geographique, geom'POINT({lon} {lat})')",
        )
        if not rows:
            return None
        uics = [c for c in str(rows[0].get("codes_uic") or "").split(";") if c.strip()]
        return str(rows[0].get("id") or ""), str(rows[0].get("libellecourt") or ""), uics

    async def ascenseurs(self, gare_id: str) -> list[dict[str, str]]:
        """Ascenseurs et escaliers mécaniques : libellé, localisation, état (OK/KO/INCONNU)."""
        rows = await self._records("etat-fonctionnement-elevatique-gare", f"gareid='{_q(gare_id)}'", limit=50)
        return [
            {
                "libelle": str(r.get("libelle") or ""),
                "localisation": str(r.get("localisationdescriptive") or ""),
                "etat": str(r.get("etat_de_fonctionnement") or "INCONNU"),
            }
            for r in rows
        ]

    async def horaires(self, uics: list[str]) -> dict[str, dict[str, str]]:
        """Horaires d'ouverture, par jour de la semaine."""
        rows = await self._records("horaires-des-gares1", _in("uic", uics, "00"), limit=7)
        return {
            str(r.get("jour") or ""): {
                "normal": str(r.get("horaire_normal") or ""),
                "ferie": str(r.get("horaire_ferie") or ""),
            }
            for r in rows
        }

    async def guichets(self, uics: list[str]) -> list[dict[str, Any]]:
        """Guichets, automates et points de vente, avec les moyens de paiement acceptés."""
        rows = await self._records("points-vente", _in("gare_code_uic", uics), limit=20)
        return [
            {
                "type": str(r.get("type_de_point_de_vente") or ""),
                "cb": r.get("cb") == "Oui",
                "especes": r.get("especes") == "Oui",
                "cheque": r.get("cheque") == "Oui",
            }
            for r in rows
        ]

    async def services(self, trigramme: str) -> list[str]:
        """Services d'attente en gare (bornes de recharge, piano, etc.)."""
        if not trigramme:
            return []
        rows = await self._records("service-d-attente-en-gare-api", f"trigramme='{_q(trigramme)}'", limit=30)
        return sorted({str(r.get("serviceattente") or "") for r in rows} - {""})

    async def accessibilite(self, uics: list[str]) -> list[str]:
        """Équipements d'accessibilité (PMR)."""
        rows = await self._records("equipements-accessibilite-en-gare", _in("uic", uics), limit=30)
        return sorted({str(r.get("accessibilite") or "") for r in rows} - {""})

    async def proprete(self, uics: list[str]) -> dict[str, Any]:
        """Dernier taux de conformité propreté publié."""
        rows = await self._records("proprete-en-gare", _in("uic", uics, "00"), limit=1, order_by="mois desc")
        if not rows:
            return {}
        r = rows[0]
        return {
            "mois": str(r.get("mois") or ""),
            "taux": r.get("taux_conformite"),
            "observations": r.get("nombre_observations"),
        }
