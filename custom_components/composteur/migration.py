"""Fusion des anciennes gares (une sous-entrée IDFM et une SNCF par gare) en une « gare » unifiée.

Se fait au démarrage, une fois que les clés d'API sont connues, parce qu'il faut interroger
les deux API pour retrouver la jumelle de chaque ancienne gare. Si une API ne répond pas, les
anciennes sous-entrées restent intactes (elles continuent de fonctionner) et on réessaie au
prochain démarrage : une fusion n'est jamais faite à moitié.
"""

from __future__ import annotations

import logging
from types import MappingProxyType
from typing import Any
import re

from homeassistant.config_entries import ConfigEntry, ConfigSubentry
from homeassistant.core import HomeAssistant

from .api import ApiError, PrimClient, SncfClient
from .const import (
    CONF_COUNT,
    CONF_IDFM_ID,
    CONF_LAT,
    CONF_LON,
    CONF_NAME,
    CONF_SNCF_ID,
    CONF_STOP_ID,
    SUB_GARE,
    SUB_GARE_IDFM,
    SUB_GARE_SNCF,
)
from .matching import completer_sncf, grouper, nom_propre

_LOGGER = logging.getLogger(__name__)
LEGACY = (SUB_GARE_IDFM, SUB_GARE_SNCF)


def cle_ancienne(sub: ConfigSubentry) -> str:
    """Clé commune à l'IDFM et à la SNCF pour un même arrêt IDFM.

    « STIF:StopArea:SP:73626: » et « stop_area:IDFM:73626 » sont le même arrêt : c'est ce qui
    permet de retrouver, par exemple, une gare IDFM enregistrée aussi côté SNCF par erreur.
    """
    ident = str(sub.data.get(CONF_STOP_ID) or "")
    m = re.search(r"(?:IDFM:|StopArea:SP:)(\d+)", ident)
    return f"idfm:{m.group(1)}" if m else f"sncf:{ident}"


def _cle_groupe(gare: dict[str, Any]) -> set[str]:
    cles = set()
    if gare["idfm"]:
        m = re.search(r"SP:(\d+)", gare["idfm"]["id"])
        if m:
            cles.add(f"idfm:{m.group(1)}")
    if gare["sncf"]:
        cles.add(f"sncf:{gare['sncf']['id']}")
    return cles


async def _chercher(nom: str, prim: PrimClient | None, sncf: SncfClient | None) -> list[dict[str, Any]]:
    candidats: list[dict[str, Any]] = []
    if sncf:
        candidats += await sncf.places(nom)
    if prim:
        candidats += await prim.places(nom)
    if sncf:
        candidats = await completer_sncf(candidats, sncf.proches)
    return grouper(candidats)


def _repli(cle: str, nom: str) -> dict[str, Any]:
    """Gare reconstruite avec ce qu'on sait déjà, quand la recherche ne retrouve pas la jumelle."""
    kind, _, ident = cle.partition(":")
    if kind == "idfm":
        return {
            "name": nom,
            "idfm": {"id": f"STIF:StopArea:SP:{ident}:"},
            "sncf": None,
            "lon": None,
            "lat": None,
        }
    return {
        "name": nom,
        "idfm": None,
        "sncf": {"id": ident} if ident.startswith("stop_area:") and "IDFM:" not in ident else None,
        "lon": None,
        "lat": None,
    }


async def async_merge_legacy_gares(
    hass: HomeAssistant, entry: ConfigEntry, prim: PrimClient | None, sncf: SncfClient | None
) -> None:
    legacy = [s for s in entry.subentries.values() if s.subentry_type in LEGACY]
    if not legacy or not (prim or sncf):
        return

    paquets: dict[str, list[ConfigSubentry]] = {}
    for sub in legacy:
        paquets.setdefault(cle_ancienne(sub), []).append(sub)

    for cle, subs in paquets.items():
        nom = nom_propre(str(subs[0].data.get(CONF_NAME) or subs[0].title))
        try:
            gares = await _chercher(nom, prim, sncf)
        except ApiError as err:
            _LOGGER.warning("Fusion de la gare « %s » reportée au prochain démarrage : %s", nom, err)
            continue
        gare = next((g for g in gares if cle in _cle_groupe(g)), None)
        if gare is None:
            _LOGGER.info("Gare « %s » : pas de jumelle trouvée, reconstruite depuis l'ancien ajout", nom)
            gare = _repli(cle, nom)

        idfm_id = gare["idfm"]["id"] if gare["idfm"] else ""
        sncf_id = gare["sncf"]["id"] if gare["sncf"] else ""
        uid = f"gare|{sncf_id}|{idfm_id}"
        if not any(s.unique_id == uid for s in entry.subentries.values()):
            hass.config_entries.async_add_subentry(
                entry,
                ConfigSubentry(
                    data=MappingProxyType(
                        {
                            CONF_NAME: gare["name"],
                            CONF_IDFM_ID: idfm_id,
                            CONF_SNCF_ID: sncf_id,
                            CONF_LON: gare["lon"],
                            CONF_LAT: gare["lat"],
                            CONF_COUNT: 20,
                        }
                    ),
                    subentry_type=SUB_GARE,
                    title=gare["name"],
                    unique_id=uid,
                ),
            )
        for sub in subs:
            hass.config_entries.async_remove_subentry(entry, sub.subentry_id)
        _LOGGER.info("Gare « %s » fusionnée (%d ancienne(s) sous-entrée(s))", gare["name"], len(subs))
