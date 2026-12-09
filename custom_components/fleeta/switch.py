"""Switch for the FLEETA integration: guessing roads for gaps in the card's route."""

from __future__ import annotations

from typing import Any

from homeassistant.components.switch import SwitchEntity
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.helpers.restore_state import RestoreEntity

from .coordinator import FleetaConfigEntry, FleetaCoordinator
from .entity import FleetaAccountEntity


async def async_setup_entry(
    hass: HomeAssistant,
    entry: FleetaConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up the switch."""
    async_add_entities([FleetaGuessRoadsSwitch(entry.runtime_data)])


class FleetaGuessRoadsSwitch(FleetaAccountEntity, RestoreEntity, SwitchEntity):
    """Guess roads when offline.

    When on, a gap in the FLEETA Car card's route (the camera was offline, or only
    the every-few-minutes positions are known) follows the most likely road,
    worked out by a free OpenStreetMap routing service (FOSSGIS). Only the two
    ends of each gap are sent. When off, a gap is a straight line. Off until
    switched on, and remembered across restarts.
    """

    _attr_translation_key = "guess_roads"
    _attr_entity_category = EntityCategory.CONFIG

    def __init__(self, coordinator: FleetaCoordinator) -> None:
        super().__init__(coordinator, "guess_roads")

    async def async_added_to_hass(self) -> None:
        """Pick up the last setting."""
        await super().async_added_to_hass()
        last = await self.async_get_last_state()
        self.coordinator.guess_roads = last is not None and last.state == "on"

    @property
    def available(self) -> bool:
        """A setting: always available, even while FLEETA cannot be reached."""
        return True

    @property
    def is_on(self) -> bool:
        """True while road guessing is on."""
        return bool(self.coordinator.guess_roads)

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Switch road guessing on."""
        self.coordinator.guess_roads = True
        self.async_write_ha_state()

    async def async_turn_off(self, **kwargs: Any) -> None:
        """Switch road guessing off: nothing more is sent, including gaps already waiting."""
        self.coordinator.guess_roads = False
        if self.coordinator.route is not None:
            self.coordinator.route.stop_guessing()
        self.async_write_ha_state()
