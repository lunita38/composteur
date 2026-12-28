"""Tracé des voies ferrées entre deux gares.

Trois sources au choix : OpenStreetMap (Overpass, complet), données ouvertes SNCF « Formes des lignes du RFN »
(incomplètes : les trous sont comblés en ligne droite) ou lignes droites. Si rien ne marche : ligne droite.
"""

from __future__ import annotations

import heapq
import logging
import math
import time
from typing import Any

import aiohttp

_LOGGER = logging.getLogger(__name__)

URL = "https://data.sncf.com/api/explore/v2.1/catalog/datasets/formes-des-lignes-du-rfn/records"
_GRILLE = 0.0008  # ≈ 80 m : deux extrémités plus proches sont considérées comme jointes
_SNAP_MAX_KM = 3.0  # une gare plus loin que ça du réseau connu = pas de voie trouvée
_TROU_MAX_KM = 2.5  # trou comblé en ligne droite entre deux extrémités de tronçons (le jeu ouvert en a)
_PENALITE = 1.6  # un trou coûte plus cher qu'une vraie voie : on préfère les tronçons connus
_DETOUR_MAX = 1.5  # chemin plus long que ça × la ligne droite = résultat jugé faux
_MARGE = 0.15  # degrés ajoutés autour des deux gares pour chercher les tronçons
_PAGES_MAX = 6
OVERPASS = ("https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter")
SOURCES = ("osm", "sncf", "droite")
_JAMBE_MAX_KM = 150  # au-delà, la zone à télécharger est trop grande : ligne droite
_BUDGET_S = 25.0  # durée totale max d'un suivi pour toutes les jambes ; ensuite, lignes droites
_ECHANTILLON_KM = 0.03  # points du chemin OSM plus proches que 30 m : écartés

_CACHE: dict[tuple[float, float, float, float], list[list[float]]] = {}


def _km(a: tuple[float, float], b: tuple[float, float]) -> float:
    """Distance en km entre deux points (lon, lat)."""
    dlat, dlon = math.radians(b[1] - a[1]), math.radians(b[0] - a[0])
    h = math.sin(dlat / 2) ** 2 + math.cos(math.radians(a[1])) * math.cos(math.radians(b[1])) * math.sin(dlon / 2) ** 2
    return 12742 * math.asin(math.sqrt(h))


def chemin(troncons: list[list[tuple[float, float]]], a: tuple[float, float], b: tuple[float, float]) -> list[list[float]] | None:
    """Plus court chemin a → b dans un réseau de tronçons (listes de points lon, lat), ou None."""
    adj: dict[tuple[int, int], list[tuple[tuple[int, int], float, list[tuple[float, float]]]]] = {}
    pos: dict[tuple[int, int], tuple[float, float]] = {}

    def cle(p: tuple[float, float]) -> tuple[int, int]:
        return round(p[0] / _GRILLE), round(p[1] / _GRILLE)

    for t in troncons:
        if len(t) < 2:
            continue
        k0, k1 = cle(t[0]), cle(t[-1])
        pos.setdefault(k0, t[0])
        pos.setdefault(k1, t[-1])
        w = sum(_km(t[i], t[i + 1]) for i in range(len(t) - 1))
        adj.setdefault(k0, []).append((k1, w, t))
        adj.setdefault(k1, []).append((k0, w, t[::-1]))
    if not adj:
        return None
    # Comble les trous : extrémités proches mais non jointes, reliées en ligne droite (plus coûteuse).
    cases: dict[tuple[int, int], list[tuple[int, int]]] = {}
    for k, p in pos.items():
        cases.setdefault((int(p[0] / 0.04), int(p[1] / 0.04)), []).append(k)
    for k, p in pos.items():
        cx, cy = int(p[0] / 0.04), int(p[1] / 0.04)
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for k2 in cases.get((cx + dx, cy + dy), []):
                    if k2 > k:
                        d = _km(p, pos[k2])
                        if 0 < d <= _TROU_MAX_KM and all(v != k2 for v, _, _ in adj[k]):
                            adj[k].append((k2, d * _PENALITE, [p, pos[k2]]))
                            adj[k2].append((k, d * _PENALITE, [pos[k2], p]))
    na = min(adj, key=lambda k: _km(pos[k], a))
    nb = min(adj, key=lambda k: _km(pos[k], b))
    if _km(pos[na], a) > _SNAP_MAX_KM or _km(pos[nb], b) > _SNAP_MAX_KM:
        return None
    dist: dict[tuple[int, int], float] = {na: 0.0}
    prev: dict[tuple[int, int], tuple[tuple[int, int], list[tuple[float, float]]]] = {}
    file = [(0.0, na)]
    while file:
        w, u = heapq.heappop(file)
        if u == nb:
            break
        if w > dist.get(u, math.inf):
            continue
        for v, x, t in adj[u]:
            if w + x < dist.get(v, math.inf):
                dist[v] = w + x
                prev[v] = (u, t)
                heapq.heappush(file, (w + x, v))
    if nb not in prev and na != nb:
        return None
    morceaux: list[list[tuple[float, float]]] = []
    u = nb
    while u != na:
        u, t = prev[u]
        morceaux.append(t)
    pts: list[tuple[float, float]] = [a]
    for t in reversed(morceaux):
        pts.extend(t)
    pts.append(b)
    longueur = sum(_km(pts[i], pts[i + 1]) for i in range(len(pts) - 1))
    if longueur > _DETOUR_MAX * _km(a, b):
        return None
    return [[round(p[0], 5), round(p[1], 5)] for p in pts]


async def _troncons(session: aiohttp.ClientSession, a: tuple[float, float], b: tuple[float, float]) -> list[list[tuple[float, float]]]:
    lat0, lat1 = min(a[1], b[1]) - _MARGE, max(a[1], b[1]) + _MARGE
    lon0, lon1 = min(a[0], b[0]) - _MARGE, max(a[0], b[0]) + _MARGE
    out: list[list[tuple[float, float]]] = []
    for page in range(_PAGES_MAX):
        params = {
            "limit": "100",
            "offset": str(page * 100),
            "select": "geo_shape",
            "where": f"in_bbox(geo_point_2d, {lat0:.4f}, {lon0:.4f}, {lat1:.4f}, {lon1:.4f})",
        }
        async with session.get(URL, params=params, timeout=aiohttp.ClientTimeout(total=20)) as rep:
            rep.raise_for_status()
            data: dict[str, Any] = await rep.json()
        res = data.get("results") or []
        for r in res:
            g = ((r.get("geo_shape") or {}).get("geometry")) or {}
            if g.get("type") == "LineString":
                out.append([(float(p[0]), float(p[1])) for p in g.get("coordinates") or []])
        if len(res) < 100:
            break
    return out


def chemin_osm(ways: list[dict[str, Any]], a: tuple[float, float], b: tuple[float, float]) -> list[list[float]] | None:
    """Plus court chemin a → b dans les voies OpenStreetMap (réponse Overpass `out geom`), ou None."""
    pos: dict[int, tuple[float, float]] = {}
    adj: dict[int, list[tuple[int, float]]] = {}
    for w in ways:
        ids, geo = w.get("nodes") or [], w.get("geometry") or []
        if len(ids) != len(geo):
            continue
        for i, g in enumerate(geo):
            if g:
                pos[ids[i]] = (g["lon"], g["lat"])
        for i in range(len(ids) - 1):
            if ids[i] in pos and ids[i + 1] in pos:
                d = _km(pos[ids[i]], pos[ids[i + 1]])
                adj.setdefault(ids[i], []).append((ids[i + 1], d))
                adj.setdefault(ids[i + 1], []).append((ids[i], d))
    if not adj:
        return None
    na = min(adj, key=lambda k: _km(pos[k], a))
    nb = min(adj, key=lambda k: _km(pos[k], b))
    if _km(pos[na], a) > _SNAP_MAX_KM or _km(pos[nb], b) > _SNAP_MAX_KM:
        return None
    dist = {na: 0.0}
    prev: dict[int, int] = {}
    file = [(0.0, na)]
    while file:
        w, u = heapq.heappop(file)
        if u == nb:
            break
        if w > dist.get(u, math.inf):
            continue
        for v, x in adj[u]:
            if w + x < dist.get(v, math.inf):
                dist[v] = w + x
                prev[v] = u
                heapq.heappush(file, (w + x, v))
    if nb not in prev and na != nb:
        return None
    ids = [nb]
    while ids[-1] != na:
        ids.append(prev[ids[-1]])
    pts = [a] + [pos[i] for i in reversed(ids)] + [b]
    if sum(_km(pts[i], pts[i + 1]) for i in range(len(pts) - 1)) > _DETOUR_MAX * _km(a, b):
        return None
    gardes = [pts[0]]
    for p in pts[1:-1]:
        if _km(gardes[-1], p) >= _ECHANTILLON_KM:
            gardes.append(p)
    gardes.append(pts[-1])
    return [[round(p[0], 5), round(p[1], 5)] for p in gardes]


async def _ways_osm(session: aiohttp.ClientSession, a: tuple[float, float], b: tuple[float, float]) -> list[dict[str, Any]]:
    m = 0.05
    bbox = f"{min(a[1], b[1]) - m:.4f},{min(a[0], b[0]) - m:.4f},{max(a[1], b[1]) + m:.4f},{max(a[0], b[0]) + m:.4f}"
    requete = f'[out:json][timeout:20];way["railway"="rail"]["usage"="main"][!"service"]({bbox});out skel geom qt;'
    derniere: Exception | None = None
    for url in OVERPASS:
        try:
            async with session.post(url, data={"data": requete}, timeout=aiohttp.ClientTimeout(total=25)) as rep:
                rep.raise_for_status()
                return (await rep.json(content_type=None)).get("elements") or []
        except (aiohttp.ClientError, TimeoutError, ValueError) as err:
            derniere = err
    raise ValueError(str(derniere))


async def jambe(
    hass: Any,
    session: aiohttp.ClientSession,
    a: tuple[float, float],
    b: tuple[float, float],
    source: str = "osm",
    fin: float | None = None,
) -> list[list[float]]:
    """Points [lon, lat] de la voie entre deux gares ; ligne droite si la source n'a rien."""
    droite = [[a[0], a[1]], [b[0], b[1]]]
    if source not in ("osm", "sncf"):
        return droite
    if _km(a, b) > _JAMBE_MAX_KM:
        return droite
    cle = (source, round(a[0], 3), round(a[1], 3), round(b[0], 3), round(b[1], 3))
    if cle in _CACHE:
        return _CACHE[cle]
    if fin is not None and time.monotonic() > fin:
        return droite  # budget épuisé : le reste du trajet en ligne droite (pas mis en cache)
    try:
        if source == "osm":
            voie = await hass.async_add_executor_job(chemin_osm, await _ways_osm(session, a, b), a, b)
        else:
            voie = await hass.async_add_executor_job(chemin, await _troncons(session, a, b), a, b)
    except (aiohttp.ClientError, TimeoutError, ValueError) as err:
        _LOGGER.debug("Voies %s indisponibles entre %s et %s : %s", source, a, b, err)
        return droite  # pas mis en cache : on réessaiera
    res = voie or droite
    _CACHE[cle] = res
    return res
