"""Composteur : départs, trajets et info trafic des transports en commun (IDFM et SNCF)."""

from __future__ import annotations

import time
from dataclasses import dataclass
from pathlib import Path

from homeassistant.components.frontend import add_extra_js_url
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse, SupportsResponse
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.event import async_call_later
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.typing import ConfigType

from homeassistant.util import dt as dt_util
import voluptuous as vol

from .api import ApiError, GaresConnexionsClient, IdfmLignesClient, PrimClient, SncfClient
from .const import (
    CARDS_URL,
    CONF_GARES_INFOS_INTERVAL,
    CONF_IDFM_DEPARTS_INTERVAL,
    CONF_IDFM_ASCENSEURS_INTERVAL,
    CONF_IDFM_TRAFIC_INTERVAL,
    CONF_PRIM_KEY,
    CONF_SNCF_DAILY_QUOTA,
    CONF_VOIES,
    DEFAULT_VOIES,
    CONF_SNCF_INTERVAL,
    CONF_SNCF_KEY,
    DEFAULT_GARES_INFOS_INTERVAL,
    DEFAULT_IDFM_DEPARTS_INTERVAL,
    DEFAULT_IDFM_ASCENSEURS_INTERVAL,
    DEFAULT_IDFM_TRAFIC_INTERVAL,
    DEFAULT_SNCF_DAILY_QUOTA,
    DEFAULT_SNCF_INTERVAL,
    DOMAIN,
    VERSION,
)
from .quota import ApiQuota
from .voies import _BUDGET_S as VOIES_BUDGET_S, jambe
from .migration import async_merge_legacy_gares
from .coordinator import (
    ComposteurCoordinator,
    GaresInfosCoordinator,
    IdfmDepartsCoordinator,
    IdfmAscenseursCoordinator,
    IdfmTraficCoordinator,
    SncfCoordinator,
    SncfVoiesCoordinator,
)

PLATFORMS = ["sensor", "button"]
CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)


@dataclass
class ComposteurData:
    """Coordinateurs actifs, par source."""

    coordinators: dict[str, ComposteurCoordinator | SncfVoiesCoordinator]


type ComposteurConfigEntry = ConfigEntry[ComposteurData]


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Sert les cartes du tableau de bord : aucune ressource à ajouter à la main."""
    js = Path(__file__).parent / "www" / "composteur-cards.js"
    if js.is_file():
        await hass.http.async_register_static_paths([StaticPathConfig(CARDS_URL, str(js), False)])
        add_extra_js_url(hass, f"{CARDS_URL}?v={VERSION}")
    hass.services.async_register(
        DOMAIN,
        "suivi_train",
        _suivi_train,
        schema=vol.Schema({vol.Required("numero"): cv.string, vol.Optional("jour"): cv.date, vol.Optional("depuis"): cv.string, vol.Optional("vers"): cv.string, vol.Optional("voies"): vol.In(["osm", "sncf", "droite"])}),
        supports_response=SupportsResponse.ONLY,
    )
    return True


async def _suivi_train(call: ServiceCall) -> ServiceResponse:
    """Suit un train par son numéro (arrêts, heures réelles, retard), sans gare à suivre."""
    hass = call.hass
    for entry in hass.config_entries.async_entries(DOMAIN):
        coord = (getattr(entry, "runtime_data", None) and entry.runtime_data.coordinators.get("sncf")) or None
        if coord is None:
            continue
        numero = call.data["numero"].strip()
        jour = call.data.get("jour") or dt_util.now().date()
        try:
            arrets = [t for sub in coord.subentries if (t := coord.target(sub))]
            suivi = await coord.client.train(
                numero, jour, call.data.get("depuis", ""), call.data.get("vers", ""), arrets
            )
        except ApiError as err:
            raise HomeAssistantError(f"Suivi du train {numero} impossible : {err}") from err
        if not suivi:
            return {"numero": numero, "jour": jour.isoformat(), "arrets": [], "introuvable": True}
        session = async_get_clientsession(hass)
        source = call.data.get("voies") or entry.options.get(CONF_VOIES, DEFAULT_VOIES)
        pts = [(a["lon"], a["lat"]) for a in suivi["arrets"] if a.get("lon") is not None and a.get("lat") is not None]
        # Une « jambe » = points de la voie entre deux gares consécutives (ligne droite si introuvable).
        fin = time.monotonic() + VOIES_BUDGET_S
        suivi["jambes"] = [await jambe(hass, session, pts[i], pts[i + 1], source, fin) for i in range(len(pts) - 1)]
        return suivi
    raise HomeAssistantError("Composteur : la clé SNCF n'est pas configurée")


def _key(entry: ConfigEntry, name: str) -> str:
    return str(entry.options.get(name) or entry.data.get(name) or "").strip()


async def async_setup_entry(hass: HomeAssistant, entry: ComposteurConfigEntry) -> bool:
    session = async_get_clientsession(hass)
    opts = entry.options
    coords: dict[str, ComposteurCoordinator] = {}
    prim_key, sncf_key = _key(entry, CONF_PRIM_KEY), _key(entry, CONF_SNCF_KEY)
    await async_merge_legacy_gares(
        hass,
        entry,
        PrimClient(session, prim_key) if prim_key else None,
        SncfClient(session, sncf_key) if sncf_key else None,
    )
    if prim := prim_key:
        client = PrimClient(session, prim)
        coords["idfm_departs"] = IdfmDepartsCoordinator(
            hass,
            entry,
            int(opts.get(CONF_IDFM_DEPARTS_INTERVAL, DEFAULT_IDFM_DEPARTS_INTERVAL)),
            client,
            IdfmLignesClient(session),
        )
        coords["idfm_trafic"] = IdfmTraficCoordinator(
            hass,
            entry,
            int(opts.get(CONF_IDFM_TRAFIC_INTERVAL, DEFAULT_IDFM_TRAFIC_INTERVAL)),
            client,
            IdfmLignesClient(session),
        )
        coords["idfm_ascenseurs"] = IdfmAscenseursCoordinator(
            hass, entry, int(opts.get(CONF_IDFM_ASCENSEURS_INTERVAL, DEFAULT_IDFM_ASCENSEURS_INTERVAL)), client
        )
    if sncf := sncf_key:
        quota = ApiQuota(hass, entry.entry_id, int(opts.get(CONF_SNCF_DAILY_QUOTA, DEFAULT_SNCF_DAILY_QUOTA)))
        await quota.async_load()
        entry.async_on_unload(quota.async_save)
        sncf_client = SncfClient(session, sncf, quota)
        coords["sncf"] = SncfCoordinator(
            hass, entry, int(opts.get(CONF_SNCF_INTERVAL, DEFAULT_SNCF_INTERVAL)), sncf_client
        )
        coords["sncf_voies"] = SncfVoiesCoordinator(hass, entry, session)
        coords["gares_infos"] = GaresInfosCoordinator(
            hass,
            entry,
            int(opts.get(CONF_GARES_INFOS_INTERVAL, DEFAULT_GARES_INFOS_INTERVAL)),
            sncf_client,
            GaresConnexionsClient(session),
        )
    for coord in coords.values():
        await coord.async_load()
        if coord.subentries:
            entry.async_create_background_task(hass, coord.async_refresh(), f"{DOMAIN}_{coord.source}_first")
    entry.runtime_data = ComposteurData(coords)
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    _link_devices(hass, entry)
    entry.async_on_unload(async_call_later(hass, 10, lambda _now: _link_devices(hass, entry)))
    entry.async_on_unload(entry.add_update_listener(_async_reload))
    return True


def _link_devices(hass: HomeAssistant, entry: ComposteurConfigEntry) -> None:
    """Rattache chaque appareil de sous-entrée à l'appareil principal.

    `via_device` est obsolète dans DeviceInfo : on utilise `via_device_id`
    sur l'appareil déjà créé (fonctionne aussi sur les HA plus anciens).
    """
    reg = dr.async_get(hass)
    devices = dr.async_entries_for_config_entry(reg, entry.entry_id)
    main = next((d for d in devices if (DOMAIN, entry.entry_id) in d.identifiers), None)
    if main is None:
        return
    for dev in devices:
        if dev.id != main.id and dev.via_device_id != main.id:
            reg.async_update_device(dev.id, via_device_id=main.id)


async def async_unload_entry(hass: HomeAssistant, entry: ComposteurConfigEntry) -> bool:
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)


async def _async_reload(hass: HomeAssistant, entry: ComposteurConfigEntry) -> None:
    """Options modifiées ou sous-entrée ajoutée : on recharge."""
    await hass.config_entries.async_reload(entry.entry_id)
