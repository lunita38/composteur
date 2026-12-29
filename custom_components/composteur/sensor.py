"""Capteurs : un par gare, ligne ou trajet, plus le diagnostic de chaque source."""

from __future__ import annotations

import re

from datetime import datetime, timedelta
from typing import Any

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity, SensorStateClass
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity
from homeassistant.util import dt as dt_util

from . import ComposteurConfigEntry
from .const import (
    CONF_LINE_ID,
    SRC_GARES_INFOS,
    SRC_IDFM_ASCENSEURS,
    SRC_IDFM_DEPARTS,
    SRC_SNCF,
    SUB_GARE,
    SUB_GARE_IDFM,
    SUB_GARE_SNCF,
    SUB_LIGNE_IDFM,
    SUB_TRAJET_SNCF,
)
from .coordinator import ComposteurCoordinator
from .entity import SOURCES, SubentryEntity, main_device, to_dt

LIST_LIMIT = 120
URBAIN_LIMIT = 40
_URBAIN = re.compile(r"^rer|transilien", re.I)
_GRACE = timedelta(seconds=30)


async def async_setup_entry(
    hass: HomeAssistant, entry: ComposteurConfigEntry, async_add_entities: AddConfigEntryEntitiesCallback
) -> None:
    coords = entry.runtime_data.coordinators
    async_add_entities([SourceSensor(c) for c in coords.values()])
    if (sncf := coords.get("sncf")) is not None and getattr(sncf.client, "quota", None) is not None:
        async_add_entities([QuotaSensor(sncf)])
    for coord in coords.values():
        for sub in coord.subentries:
            if coord.source == SRC_GARES_INFOS:
                ent: SensorEntity = GareInfosSensor(coord, sub, "infos_gare")
            elif sub.subentry_type == SUB_LIGNE_IDFM:
                if coord.source == SRC_IDFM_ASCENSEURS:
                    ent = AscenseursSensor(coord, sub, "ascenseurs")
                else:
                    ent = TraficSensor(coord, sub, "trafic")
            elif sub.subentry_type == SUB_TRAJET_SNCF:
                ent = NextSensor(coord, sub, "prochain_train", "trains")
            elif sub.subentry_type == SUB_GARE:
                # Une gare, deux sources de départs : un capteur chacune, dans le même appareil.
                key = "prochain_depart_idfm" if coord.source == SRC_IDFM_DEPARTS else "prochain_depart_sncf"
                ent = NextSensor(coord, sub, key, "departs")
            elif sub.subentry_type in (SUB_GARE_IDFM, SUB_GARE_SNCF):
                ent = NextSensor(coord, sub, "prochain_depart", "departs")
            else:
                continue
            async_add_entities([ent], config_subentry_id=sub.subentry_id)


class NextSensor(SubentryEntity, SensorEntity):
    """Prochain départ (horodatage) ; la liste complète en attribut."""

    _attr_device_class = SensorDeviceClass.TIMESTAMP
    _unrecorded_attributes = frozenset({"departs", "trains", "passes"})

    def __init__(self, coordinator: ComposteurCoordinator, subentry, key: str, list_key: str) -> None:
        super().__init__(coordinator, subentry, key)
        self._list_key = list_key

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        # Trains SNCF : la voie vient des départs IDFM (même numéro de train), suivre leurs mises à jour.
        if self.coordinator.source == SRC_SNCF:
            for key in ("sncf_voies", "idfm_departs"):
                if (other := self._coord(key)) is not None:
                    self.async_on_remove(other.async_add_listener(self.async_write_ha_state))

    def _coord(self, key: str):
        return self.coordinator.config_entry.runtime_data.coordinators.get(key)

    def _voie(self, item: dict[str, Any]) -> str:
        """Voie d'un train SNCF : flux SNCF temps réel (numéro + gare), sinon départs IDFM (numéro)."""
        num = item.get("numero")
        if not num:
            return ""
        if (sv := self._coord("sncf_voies")) is not None and item.get("uic"):
            if voie := (sv.data or {}).get(f"{num}|{item['uic']}"):
                return voie
        if (idfm := self._coord("idfm_departs")) is not None:
            for slot in (idfm.data or {}).values():
                for d in slot.get("donnees") or []:
                    if d.get("numero") == num and d.get("voie"):
                        return d["voie"]
        return ""

    def _voie_arrivee(self, item: dict[str, Any]) -> str:
        """Voie d'arrivée d'un train SNCF : flux SNCF temps réel (numéro + gare d'arrivée)."""
        num = item.get("numero")
        if num and item.get("uic_arrivee") and (sv := self._coord("sncf_voies")) is not None:
            return (sv.data or {}).get(f"{num}|{item['uic_arrivee']}|arrivee", "")
        return ""

    def _avec_voies(self, d: dict[str, Any]) -> dict[str, Any]:
        """Complète un train SNCF avec sa voie de départ et sa voie d'arrivée."""
        if not d.get("voie") and (voie := self._voie(d)):
            d = {**d, "voie": voie}
        if not d.get("voie_arrivee") and (arrivee := self._voie_arrivee(d)):
            d = {**d, "voie_arrivee": arrivee}
        return d

    def _upcoming(self) -> list[dict[str, Any]]:
        now = dt_util.now()
        items = self.slot.get("donnees") or []
        sncf = self.coordinator.source == SRC_SNCF
        out = []
        nb_urbain = 0
        for d in items:
            t = to_dt(d.get("depart"))
            if t is None or t < now - _GRACE:
                continue
            if sncf:
                d = self._avec_voies(d)
            if sncf and _URBAIN.search(str(d.get("mode") or "")):
                # RER et Transilien (omniprésents à Gare de Lyon) ne doivent pas chasser les grandes lignes.
                if nb_urbain >= URBAIN_LIMIT:
                    continue
                nb_urbain += 1
            out.append(d)
            if len(out) >= LIST_LIMIT:
                break
        return out

    def _passes(self) -> list[dict[str, Any]]:
        """Trains déjà partis, gardés pour les montrer « en route » ou « arrivés »."""
        now = dt_util.now()
        out = []
        for d in self.slot.get("donnees") or []:
            t = to_dt(d.get("depart"))
            if t is not None and t < now - _GRACE:
                out.append(d)
        return out

    @property
    def native_value(self) -> datetime | None:
        items = self._upcoming()
        return to_dt(items[0]["depart"]) if items else None

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        items = self._upcoming()
        attrs = self.base_attrs()
        attrs[self._list_key] = items
        if self._list_key == "trains":
            attrs["passes"] = self._passes()
        if fin := getattr(self.slot.get("donnees"), "fin_service", 0):
            attrs["fin_service"] = fin  # lignes dont le dernier départ est passé
        if items:
            attrs["retard"] = items[0].get("retard", 0)
            attrs["destination"] = items[0].get("destination") or items[0].get("direction") or ""
            attrs["voie"] = items[0].get("voie") or ""
        if self.subentry.subentry_type != SUB_TRAJET_SNCF:
            attrs["stop_id"] = self.coordinator.target(self.subentry)
        return attrs



ETATS = {"BLOCKING": "Interrompu", "DISTURBED": "Perturbé", "INFORMATION": "Info"}


class TraficSensor(SubentryEntity, SensorEntity):
    """Info trafic d'une ligne : OK, Travaux, Perturbé, Interrompu ou Info."""

    _unrecorded_attributes = frozenset({"perturbations"})

    @property
    def _data(self) -> dict[str, Any]:
        return self.slot.get("donnees") or {}

    @property
    def native_value(self) -> str | None:
        if not self.slot:
            return None
        live = [p for p in self._data.get("perturbations") or [] if p["en_cours"] and not p["ascenseur"]]
        if not live:
            return "OK"
        sev = {p["severite"] for p in live}
        if "BLOCKING" in sev:
            return "Interrompu"
        if "DISTURBED" in sev:
            return "Perturbé"
        if any(str(p["cause"]).upper() in ("WORKS", "TRAVAUX") for p in live):
            return "Travaux"
        return "Info"

    @property
    def icon(self) -> str:
        return {
            "OK": "mdi:check-circle-outline",
            "Travaux": "mdi:hammer-wrench",
            "Perturbé": "mdi:alert-outline",
            "Interrompu": "mdi:close-octagon-outline",
        }.get(self.native_value or "", "mdi:information-outline")

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        d = self._data
        items = d.get("perturbations") or []
        attrs = self.base_attrs()
        attrs.update(
            {
                "line_id": self.subentry.data.get(CONF_LINE_ID),
                "ligne": d.get("nom") or "",
                "code": d.get("code") or "",
                "mode": d.get("mode") or "",
                "en_cours": sum(1 for p in items if p["en_cours"] and not p["ascenseur"]),
                "a_venir": sum(1 for p in items if not p["en_cours"] and not p["ascenseur"]),
                "ascenseurs_en_panne": sum(1 for p in items if p["en_cours"] and p["ascenseur"]),
                "couleur": d.get("couleur") or "",
                "couleur_texte": d.get("couleur_texte") or "",
                "reseau": d.get("reseau") or "",
                "type_ligne": d.get("type_ligne") or "",
                "perturbations": items,
            }
        )
        return attrs


class AscenseursSensor(SubentryEntity, SensorEntity):
    """Pannes d'ascenseur annoncées sur une ligne : état = nombre d'ascenseurs concernés."""

    _attr_icon = "mdi:elevator"
    _unrecorded_attributes = frozenset({"pannes"})

    @property
    def _pannes(self) -> list[dict[str, Any]]:
        return self.slot.get("donnees") or []

    @property
    def native_value(self) -> int | None:
        if not self.slot:
            return None
        return len({(p["station"], p["emplacement"], p["direction"]) for p in self._pannes})

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        attrs = self.base_attrs()
        attrs["line_id"] = self.subentry.data.get(CONF_LINE_ID)
        attrs["pannes"] = self._pannes
        return attrs


class GareInfosSensor(SubentryEntity, SensorEntity):
    """Infos Gares & Connexions d'une gare SNCF : état = nombre d'ascenseurs/escaliers en panne."""

    _attr_icon = "mdi:information-outline"
    _unrecorded_attributes = frozenset({"ascenseurs", "horaires", "guichets", "services", "accessibilite"})

    @property
    def _data(self) -> dict[str, Any]:
        return self.slot.get("donnees") or {}

    @property
    def native_value(self) -> int | None:
        if not self.slot:
            return None
        return sum(1 for a in self._data.get("ascenseurs") or [] if a.get("etat") not in ("OK", "INCONNU"))

    @property
    def icon(self) -> str:
        return "mdi:alert-outline" if (self.native_value or 0) > 0 else "mdi:information-outline"

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        d = self._data
        attrs = self.base_attrs()
        attrs.update(
            {
                "ascenseurs": d.get("ascenseurs") or [],
                "horaires": d.get("horaires") or {},
                "guichets": d.get("guichets") or [],
                "services": d.get("services") or [],
                "accessibilite": d.get("accessibilite") or [],
                "proprete": d.get("proprete") or {},
            }
        )
        return attrs


class SourceSensor(CoordinatorEntity, SensorEntity):
    """Diagnostic : dernière actualisation réussie d'une source."""

    _attr_has_entity_name = True
    _attr_device_class = SensorDeviceClass.TIMESTAMP
    _attr_entity_category = EntityCategory.DIAGNOSTIC
    _attr_translation_key = "derniere_actualisation"

    def __init__(self, coordinator) -> None:
        super().__init__(coordinator)
        entry = coordinator.config_entry
        self._attr_unique_id = f"{entry.entry_id}_{coordinator.source}_maj"
        self._attr_translation_placeholders = {"source": SOURCES.get(coordinator.source, coordinator.source)}
        self._attr_device_info = main_device(entry)

    @property
    def available(self) -> bool:
        return True

    @property
    def native_value(self) -> datetime | None:
        return self.coordinator.last_success

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return {
            "source": self.coordinator.source,
            "refus_429": self.coordinator.refus_429,
            "erreur": self.coordinator.last_error,
            "abonnements": len(self.coordinator.subentries),
        }


class QuotaSensor(CoordinatorEntity[ComposteurCoordinator], SensorEntity):
    """Requêtes de la clé SNCF sur 24 h glissantes ; pause automatique si le quota est atteint."""

    _attr_has_entity_name = True
    _attr_entity_category = EntityCategory.DIAGNOSTIC
    _attr_translation_key = "quota_sncf"
    _attr_native_unit_of_measurement = "requêtes"
    _attr_state_class = SensorStateClass.MEASUREMENT
    _attr_icon = "mdi:counter"

    def __init__(self, coordinator: ComposteurCoordinator) -> None:
        super().__init__(coordinator)
        self._attr_unique_id = f"{coordinator.config_entry.entry_id}_quota_sncf"
        self._attr_device_info = main_device(coordinator.config_entry)

    @property
    def _quota(self):
        return self.coordinator.client.quota

    @property
    def available(self) -> bool:
        return True

    @property
    def native_value(self) -> int:
        return self._quota.utilisees

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        q = self._quota
        fin = q.pause_jusqua
        return {
            "limite_par_jour": q.limite,
            "restantes": q.restantes,
            "utilise_pourcent": round(100 * q.utilisees / q.limite, 1) if q.limite else 0,
            "en_pause": q.en_pause,
            "pause_jusqua": fin.isoformat() if fin else None,
        }
