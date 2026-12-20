"""Fixtures communes."""

import pytest
from pytest_homeassistant_custom_component.common import mock_component

pytest_plugins = "pytest_homeassistant_custom_component"


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(enable_custom_integrations):
    yield


@pytest.fixture(autouse=True)
def no_frontend(hass):
    """Le paquet du frontend n'est pas installé pour les tests."""
    mock_component(hass, "frontend")
    # add_extra_js_url écrit dans cette clé, créée normalement par le frontend.
    hass.data.setdefault("frontend_extra_module_url", set())
    yield
