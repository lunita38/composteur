"""Un bouton « Actualiser » par source."""

from __future__ import annotations

from homeassistant.components.button import ButtonEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from . import ComposteurConfigEntry
from .coordinator import ComposteurCoordinator
from .entity import SOURCES, main_device


async def async_setup_entry(
    hass: HomeAssistant, entry: ComposteurConfigEntry, async_add_entities: AddConfigEntryEntitiesCallback
) -> None:
    async_add_entities(RefreshButton(c) for c in entry.runtime_data.coordinators.values())


class RefreshButton(ButtonEntity):
    _attr_has_entity_name = True
    _attr_translation_key = "actualiser"
    _attr_icon = "mdi:refresh"

    def __init__(self, coordinator: ComposteurCoordinator) -> None:
        self.coordinator = coordinator
        entry = coordinator.config_entry
        self._attr_unique_id = f"{entry.entry_id}_{coordinator.source}_actualiser"
        self._attr_translation_placeholders = {"source": SOURCES.get(coordinator.source, coordinator.source)}
        self._attr_device_info = main_device(entry)

    async def async_press(self) -> None:
        await self.coordinator.async_force_refresh()
