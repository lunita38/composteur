"""Rapprochement des gares : un même lieu est connu des deux API sous deux identifiants.

La recherche renvoie « Paris Gare de Lyon » côté SNCF et « Gare de Lyon (Paris 12e) » côté
IDFM. On les rapproche par la position (moins de 800 m) ET par un mot significatif commun,
pas par le nom seul : « Gare de Lyon » existe aussi en arrêts de bus.
"""

from __future__ import annotations

from math import asin, cos, radians, sin, sqrt
import re
import unicodedata
from typing import Any

MAX_DISTANCE_M = 800

# Mots qui ne distinguent pas une gare d'une autre.
_VIDES = {
    "gare", "de", "du", "des", "la", "le", "les", "d", "l", "et", "sur", "en", "a", "au", "aux",
    "paris", "hall", "rer", "metro", "tram", "bus", "sncf", "ratp", "station", "arret",
}


def _sans_accents(texte: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFD", texte) if unicodedata.category(c) != "Mn")


def mots(nom: str) -> set[str]:
    """Mots significatifs d'un nom de gare (« Gare du Nord (Paris 10e) » → {nord})."""
    out = set()
    for m in re.split(r"[^a-z0-9]+", _sans_accents(nom).lower()):
        if not m or m in _VIDES or m.isdigit() or re.fullmatch(r"\d+(e|er|eme)", m):
            continue
        out.add(m)
    return out


def distance_m(a: tuple[float, float], b: tuple[float, float]) -> float:
    """Distance en mètres entre deux points (lon, lat)."""
    lon1, lat1, lon2, lat2 = map(radians, (a[0], a[1], b[0], b[1]))
    h = sin((lat2 - lat1) / 2) ** 2 + cos(lat1) * cos(lat2) * sin((lon2 - lon1) / 2) ** 2
    return 2 * 6371000 * asin(sqrt(h))


def nom_propre(nom: str) -> str:
    """« Paris Montparnasse Hall 1 - 2 (Paris) » → « Paris Montparnasse »."""
    nom = re.sub(r"\s*\([^)]*\)\s*$", "", nom).strip()
    nom = re.sub(r"\s+Hall\s+\d+(\s*-\s*\d+)?\s*$", "", nom, flags=re.I).strip()
    return nom or "Gare"


def _point(c: dict[str, Any]) -> tuple[float, float] | None:
    return (c["lon"], c["lat"]) if c.get("lon") is not None and c.get("lat") is not None else None


def _proches(sncf: dict[str, Any], idfm: dict[str, Any]) -> tuple[int, float] | None:
    """(mots communs, distance) si les deux arrêts sont le même lieu, sinon None."""
    communs = len(mots(sncf["name"]) & mots(idfm["name"]))
    if not communs:
        return None
    a, b = _point(sncf), _point(idfm)
    dist = distance_m(a, b) if a and b else 0.0
    if dist > MAX_DISTANCE_M:
        return None
    return communs, dist


def grouper(candidats: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Candidats {kind: sncf|idfm, id, name, lon, lat} → gares {name, sncf, idfm, lon, lat}.

    Une gare reliée aux deux API passe avant les autres ; à égalité, l'ordre de la recherche.
    """
    vus: set[tuple[str, str]] = set()
    sncf: list[dict[str, Any]] = []
    idfm: list[dict[str, Any]] = []
    for c in candidats:
        cle = (c["kind"], c["id"])
        if cle in vus:
            continue
        vus.add(cle)
        (sncf if c["kind"] == "sncf" else idfm).append(c)

    gares = [{"sncf": c, "idfm": None, "_dist": None} for c in sncf]
    seuls: list[dict[str, Any]] = []
    for c in idfm:
        meilleur = None
        for g in gares:
            lien = _proches(g["sncf"], c)
            if lien is None:
                continue
            # le plus de mots communs, puis le plus proche
            if meilleur is None or (-lien[0], lien[1]) < (-meilleur[1][0], meilleur[1][1]):
                meilleur = (g, lien)
        if meilleur is not None and (meilleur[0]["idfm"] is None or meilleur[1][1] < meilleur[0]["_dist"]):
            ancien = meilleur[0]["idfm"]
            if ancien is not None:
                seuls.append(ancien)
            meilleur[0]["idfm"], meilleur[0]["_dist"] = c, meilleur[1][1]
        else:
            seuls.append(c)

    out: list[dict[str, Any]] = []
    for g in gares:
        base = g["sncf"]
        out.append(
            {
                "name": nom_propre(base["name"]),
                "sncf": base,
                "idfm": g["idfm"],
                "lon": base.get("lon"),
                "lat": base.get("lat"),
            }
        )
    for c in seuls:
        out.append({"name": nom_propre(c["name"]), "sncf": None, "idfm": c, "lon": c.get("lon"), "lat": c.get("lat")})
    # Reliées aux deux API d'abord ; sorted est stable, l'ordre de la recherche est gardé.
    return sorted(out, key=lambda g: 0 if g["sncf"] and g["idfm"] else 1)


async def completer_sncf(candidats: list[dict[str, Any]], proches) -> list[dict[str, Any]]:
    """Ajoute les gares SNCF trouvées autour des arrêts IDFM qui n'ont pas de jumelle SNCF.

    « proches(lon, lat) » renvoie les candidats SNCF autour d'un point. On ne garde que ceux qui se
    rapprochent vraiment d'un arrêt IDFM (même règle que le rapprochement), pour ne pas ajouter
    de gares voisines sans rapport.
    """
    out = list(candidats)
    deja = {c["id"] for c in candidats if c["kind"] == "sncf"}
    for idfm in [c for c in candidats if c["kind"] == "idfm" and c.get("lon") is not None][:3]:
        if any(_proches(s, idfm) is not None for s in candidats if s["kind"] == "sncf"):
            continue
        try:
            voisins = await proches(idfm["lon"], idfm["lat"])
        except Exception:  # noqa: BLE001 - la recherche par nom reste valable sans ce complément
            continue
        for v in voisins:
            if v["kind"] == "sncf" and v["id"] not in deja and _proches(v, idfm) is not None:
                deja.add(v["id"])
                out.append(v)
        # Paris Gare de Lyon : dans la couverture SNCF, la gare n'existe que sous son identifiant IDFM,
        # et c'est avec lui que l'API SNCF donne ses départs (grandes lignes comprises).
        if idfm.get("via") == "sncf" and idfm.get("raw_id") and idfm["raw_id"] not in deja:
            if not any(s["kind"] == "sncf" and _proches(s, idfm) is not None for s in out):
                deja.add(idfm["raw_id"])
                out.append({**idfm, "kind": "sncf", "id": idfm["raw_id"]})
    return out
