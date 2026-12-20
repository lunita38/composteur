"""Bases communes des entités."""

from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

from homeassistant.config_entries import ConfigEntry, ConfigSubentry
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.update_coordinator import CoordinatorEntity
from homeassistant.util import dt as dt_util

from .const import DOMAIN, SUB_GARE, SUB_GARE_IDFM, SUB_GARE_SNCF, SUB_LIGNE_IDFM, SUB_TRAJET_SNCF, VERSION
from .coordinator import ComposteurCoordinator

PARIS = ZoneInfo("Europe/Paris")
MODELES = {
    SUB_GARE: "Gare",
    SUB_GARE_IDFM: "Gare IDFM",
    SUB_LIGNE_IDFM: "Ligne IDFM",
    SUB_TRAJET_SNCF: "Trajet SNCF",
    SUB_GARE_SNCF: "Gare SNCF",
}
SOURCES = {
    "idfm_departs": "IDFM départs",
    "idfm_trafic": "IDFM info trafic",
    "idfm_ascenseurs": "IDFM ascenseurs",
    "sncf": "SNCF",
    "sncf_voies": "SNCF voies",
    "gares_infos": "Gares & Connexions",
}


def to_dt(value: str | None) -> datetime | None:
    """ISO avec ou sans fuseau (sans = heure de Paris, comme l'API SNCF) → datetime aware."""
    if not value:
        return None
    parsed = dt_util.parse_datetime(value)
    if parsed is None:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=PARIS)


def main_device(entry: ConfigEntry) -> DeviceInfo:
    return DeviceInfo(
        identifiers={(DOMAIN, entry.entry_id)},
        name="Composteur",
        manufacturer="Composteur",
        model="Sources",
        sw_version=VERSION,
        entry_type=DeviceEntryType.SERVICE,
    )


class SubentryEntity(CoordinatorEntity[ComposteurCoordinator]):
    """Entité liée à une sous-entrée (une gare, une ligne, un trajet)."""

    _attr_has_entity_name = True

    def __init__(self, coordinator: ComposteurCoordinator, subentry: ConfigSubentry, key: str) -> None:
        super().__init__(coordinator)
        self.subentry = subentry
        entry = coordinator.config_entry
        self._attr_unique_id = f"{entry.entry_id}_{subentry.subentry_id}_{key}"
        self._attr_translation_key = key
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, f"{entry.entry_id}_{subentry.subentry_id}")},
            name=subentry.title,
            manufacturer="Composteur",
            model=MODELES.get(subentry.subentry_type, subentry.subentry_type),
            entry_type=DeviceEntryType.SERVICE,
            via_device=(DOMAIN, entry.entry_id),
        )

    @property
    def slot(self) -> dict:
        return (self.coordinator.data or {}).get(self.subentry.subentry_id) or {}

    @property
    def available(self) -> bool:
        return bool(self.slot)  # disponible tant qu'une réponse (même mémorisée) existe

    def base_attrs(self) -> dict:
        s = self.slot
        return {
            "type": self.subentry.subentry_type,
            "maj": s.get("maj"),
            "memorise": bool(s.get("memorise")),
            "erreur": s.get("erreur"),
            "source": self.coordinator.source,
        }
