"""Formulaires : clés d'API, options, et une sous-entrée par gare, ligne ou trajet."""

from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.config_entries import (
    ConfigEntry,
    ConfigFlow,
    ConfigFlowResult,
    ConfigSubentryFlow,
    OptionsFlow,
    SubentryFlowResult,
)
from homeassistant.core import callback
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.selector import (
    BooleanSelector,
    NumberSelector,
    NumberSelectorConfig,
    NumberSelectorMode,
    SelectOptionDict,
    SelectSelector,
    SelectSelectorConfig,
    SelectSelectorMode,
    TextSelector,
    TextSelectorConfig,
    TextSelectorType,
    TimeSelector,
)

from .api import ApiError, AuthError, PrimClient, SncfClient
from .const import (
    CONF_COUNT,
    CONF_END,
    CONF_FROM,
    CONF_FROM_NAME,
    CONF_GARES_INFOS_INTERVAL,
    CONF_IDFM_DEPARTS_INTERVAL,
    CONF_IDFM_TRAFIC_INTERVAL,
    CONF_LINE_ID,
    CONF_NAME,
    CONF_NIGHT_END,
    CONF_NIGHT_PAUSE,
    CONF_NIGHT_START,
    CONF_PRIM_KEY,
    CONF_SNCF_INTERVAL,
    CONF_SNCF_KEY,
    CONF_START,
    CONF_STOP_ID,
    CONF_TO,
    CONF_TO_NAME,
    DEFAULT_GARES_INFOS_INTERVAL,
    DEFAULT_IDFM_DEPARTS_INTERVAL,
    DEFAULT_IDFM_TRAFIC_INTERVAL,
    DEFAULT_NIGHT_END,
    DEFAULT_NIGHT_START,
    DEFAULT_SNCF_INTERVAL,
    DOMAIN,
    SUB_GARE_IDFM,
    SUB_GARE_SNCF,
    SUB_LIGNE_IDFM,
    SUB_TRAJET_SNCF,
)

PASSWORD = TextSelector(TextSelectorConfig(type=TextSelectorType.PASSWORD))
TEXT = TextSelector()
MANUAL = "__manuel__"


def _minutes(default: int) -> NumberSelector:
    return NumberSelector(NumberSelectorConfig(min=1, max=60, step=1, unit_of_measurement="min", mode=NumberSelectorMode.BOX))


def _minutes_longues() -> NumberSelector:
    """Pour les sources sans quota (surtout statiques) : intervalle plus large possible."""
    return NumberSelector(NumberSelectorConfig(min=15, max=720, step=15, unit_of_measurement="min", mode=NumberSelectorMode.BOX))


async def _check_keys(hass, prim: str, sncf: str) -> dict[str, str]:
    """Vérifie chaque clé fournie ; renvoie les erreurs par champ."""
    errors: dict[str, str] = {}
    session = async_get_clientsession(hass)
    if not prim and not sncf:
        return {"base": "no_key"}
    if prim:
        try:
            await PrimClient(session, prim).search("Châtelet", "stop_area")
        except AuthError:
            errors[CONF_PRIM_KEY] = "invalid_key"
        except ApiError:
            errors[CONF_PRIM_KEY] = "cannot_connect"
    if sncf:
        try:
            await SncfClient(session, sncf).search("Paris")
        except AuthError:
            errors[CONF_SNCF_KEY] = "invalid_key"
        except ApiError:
            errors[CONF_SNCF_KEY] = "cannot_connect"
    return errors


class ComposteurConfigFlow(ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        await self.async_set_unique_id(DOMAIN)
        self._abort_if_unique_id_configured()
        errors: dict[str, str] = {}
        if user_input is not None:
            prim = (user_input.get(CONF_PRIM_KEY) or "").strip()
            sncf = (user_input.get(CONF_SNCF_KEY) or "").strip()
            errors = await _check_keys(self.hass, prim, sncf)
            if not errors:
                return self.async_create_entry(title="Composteur", data={CONF_PRIM_KEY: prim, CONF_SNCF_KEY: sncf})
        return self.async_show_form(
            step_id="user",
            data_schema=vol.Schema(
                {vol.Optional(CONF_PRIM_KEY): PASSWORD, vol.Optional(CONF_SNCF_KEY): PASSWORD}
            ),
            errors=errors,
        )

    async def async_step_reconfigure(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        entry = self._get_reconfigure_entry()
        errors: dict[str, str] = {}
        if user_input is not None:
            prim = (user_input.get(CONF_PRIM_KEY) or "").strip()
            sncf = (user_input.get(CONF_SNCF_KEY) or "").strip()
            errors = await _check_keys(self.hass, prim, sncf)
            if not errors:
                return self.async_update_reload_and_abort(entry, data={CONF_PRIM_KEY: prim, CONF_SNCF_KEY: sncf})
        return self.async_show_form(
            step_id="reconfigure",
            data_schema=self.add_suggested_values_to_schema(
                vol.Schema({vol.Optional(CONF_PRIM_KEY): PASSWORD, vol.Optional(CONF_SNCF_KEY): PASSWORD}),
                entry.data,
            ),
            errors=errors,
        )

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:
        return ComposteurOptionsFlow()

    @classmethod
    @callback
    def async_get_supported_subentry_types(cls, config_entry: ConfigEntry) -> dict[str, type[ConfigSubentryFlow]]:
        types: dict[str, type[ConfigSubentryFlow]] = {}
        if config_entry.data.get(CONF_PRIM_KEY):
            types[SUB_GARE_IDFM] = GareIdfmFlow
            types[SUB_LIGNE_IDFM] = LigneIdfmFlow
        if config_entry.data.get(CONF_SNCF_KEY):
            types[SUB_TRAJET_SNCF] = TrajetSncfFlow
            types[SUB_GARE_SNCF] = GareSncfFlow
        return types


class ComposteurOptionsFlow(OptionsFlow):
    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            return self.async_create_entry(data=user_input)
        schema = vol.Schema(
            {
                vol.Required(CONF_IDFM_DEPARTS_INTERVAL, default=DEFAULT_IDFM_DEPARTS_INTERVAL): _minutes(3),
                vol.Required(CONF_IDFM_TRAFIC_INTERVAL, default=DEFAULT_IDFM_TRAFIC_INTERVAL): _minutes(5),
                vol.Required(CONF_SNCF_INTERVAL, default=DEFAULT_SNCF_INTERVAL): _minutes(5),
                vol.Required(CONF_GARES_INFOS_INTERVAL, default=DEFAULT_GARES_INFOS_INTERVAL): _minutes_longues(),
                vol.Required(CONF_NIGHT_PAUSE, default=True): BooleanSelector(),
                vol.Required(CONF_NIGHT_START, default=DEFAULT_NIGHT_START): TimeSelector(),
                vol.Required(CONF_NIGHT_END, default=DEFAULT_NIGHT_END): TimeSelector(),
            }
        )
        return self.async_show_form(
            step_id="init", data_schema=self.add_suggested_values_to_schema(schema, self.config_entry.options)
        )


class _SearchFlow(ConfigSubentryFlow):
    """Recherche par nom, puis choix dans la liste (ou saisie manuelle de l'identifiant)."""

    id_key = CONF_STOP_ID

    def __init__(self) -> None:
        self._results: list[tuple[str, str]] = []
        self._data: dict[str, Any] = {}

    async def _search(self, query: str) -> list[tuple[str, str]]:
        raise NotImplementedError

    def _prim(self) -> PrimClient:
        return PrimClient(async_get_clientsession(self.hass), self._get_entry().data[CONF_PRIM_KEY])

    def _sncf(self) -> SncfClient:
        return SncfClient(async_get_clientsession(self.hass), self._get_entry().data[CONF_SNCF_KEY])

    async def _run_search(self, step: str, query: str) -> dict[str, str]:
        try:
            self._results = await self._search(query)
        except ApiError:
            return {"base": "cannot_connect"}
        return {} if self._results else {"base": "no_result"}

    def _pick_schema(self, key: str = "choix") -> vol.Schema:
        options = [SelectOptionDict(value=i, label=n) for i, n in self._results]
        options.append(SelectOptionDict(value=MANUAL, label="Saisir l'identifiant à la main"))
        return vol.Schema(
            {
                vol.Required(key): SelectSelector(
                    SelectSelectorConfig(options=options, mode=SelectSelectorMode.LIST)
                )
            }
        )

    def _label(self, value: str) -> str:
        return next((n for i, n in self._results if i == value), value)

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> SubentryFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            if user_input.get("manuel"):
                return await self.async_step_manuel()
            errors = await self._run_search("user", user_input["recherche"])
            if not errors:
                return await self.async_step_choix()
        return self.async_show_form(
            step_id="user",
            data_schema=vol.Schema({vol.Required("recherche"): TEXT, vol.Optional("manuel", default=False): BooleanSelector()}),
            errors=errors,
        )

    async def async_step_choix(self, user_input: dict[str, Any] | None = None) -> SubentryFlowResult:
        if user_input is not None:
            if user_input["choix"] == MANUAL:
                return await self.async_step_manuel()
            return self._finish(user_input["choix"], self._label(user_input["choix"]))
        return self.async_show_form(step_id="choix", data_schema=self._pick_schema())

    async def async_step_manuel(self, user_input: dict[str, Any] | None = None) -> SubentryFlowResult:
        if user_input is not None:
            ident = user_input[self.id_key].strip()
            return self._finish(ident, (user_input.get(CONF_NAME) or ident).strip())
        return self.async_show_form(
            step_id="manuel",
            data_schema=vol.Schema({vol.Required(self.id_key): TEXT, vol.Optional(CONF_NAME): TEXT}),
        )

    def _finish(self, ident: str, name: str) -> SubentryFlowResult:
        for sub in self._get_entry().subentries.values():
            if sub.unique_id == ident:
                return self.async_abort(reason="already_configured")
        return self.async_create_entry(title=name, data={self.id_key: ident, CONF_NAME: name}, unique_id=ident)


class GareIdfmFlow(_SearchFlow):
    async def _search(self, query: str) -> list[tuple[str, str]]:
        return await self._prim().search(query, "stop_area")


class LigneIdfmFlow(_SearchFlow):
    id_key = CONF_LINE_ID

    async def _search(self, query: str) -> list[tuple[str, str]]:
        return await self._prim().search(query, "line")


class GareSncfFlow(_SearchFlow):
    async def _search(self, query: str) -> list[tuple[str, str]]:
        return await self._sncf().search(query)

    def _finish(self, ident: str, name: str) -> SubentryFlowResult:
        for sub in self._get_entry().subentries.values():
            if sub.unique_id == ident:
                return self.async_abort(reason="already_configured")
        return self.async_create_entry(
            title=name, data={CONF_STOP_ID: ident, CONF_NAME: name, CONF_COUNT: 20}, unique_id=ident
        )


class TrajetSncfFlow(ConfigSubentryFlow):
    """Gare de départ, gare d'arrivée, puis créneau horaire."""

    def __init__(self) -> None:
        self._from: list[tuple[str, str]] = []
        self._to: list[tuple[str, str]] = []

    def _client(self) -> SncfClient:
        return SncfClient(async_get_clientsession(self.hass), self._get_entry().data[CONF_SNCF_KEY])

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> SubentryFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            try:
                client = self._client()
                self._from = await client.search(user_input["depart"])
                self._to = await client.search(user_input["arrivee"])
            except ApiError:
                errors["base"] = "cannot_connect"
            else:
                if not self._from or not self._to:
                    errors["base"] = "no_result"
                else:
                    return await self.async_step_choix()
        return self.async_show_form(
            step_id="user",
            data_schema=vol.Schema({vol.Required("depart"): TEXT, vol.Required("arrivee"): TEXT}),
            errors=errors,
        )

    async def async_step_choix(self, user_input: dict[str, Any] | None = None) -> SubentryFlowResult:
        if user_input is not None:
            fr, to = user_input[CONF_FROM], user_input[CONF_TO]
            fn = next((n for i, n in self._from if i == fr), fr)
            tn = next((n for i, n in self._to if i == to), to)
            start, end = user_input[CONF_START], user_input[CONF_END]
            title = f"{fn} → {tn} ({start[:5]}-{end[:5]})"
            uid = f"{fr}|{to}|{start}|{end}"
            if any(s.unique_id == uid for s in self._get_entry().subentries.values()):
                return self.async_abort(reason="already_configured")
            return self.async_create_entry(
                title=title,
                data={
                    CONF_FROM: fr,
                    CONF_TO: to,
                    CONF_FROM_NAME: fn,
                    CONF_TO_NAME: tn,
                    CONF_START: start,
                    CONF_END: end,
                    CONF_COUNT: int(user_input.get(CONF_COUNT, 10)),
                },
                unique_id=uid,
            )

        def sel(results: list[tuple[str, str]]) -> SelectSelector:
            return SelectSelector(
                SelectSelectorConfig(
                    options=[SelectOptionDict(value=i, label=n) for i, n in results], mode=SelectSelectorMode.DROPDOWN
                )
            )

        return self.async_show_form(
            step_id="choix",
            data_schema=vol.Schema(
                {
                    vol.Required(CONF_FROM, default=self._from[0][0]): sel(self._from),
                    vol.Required(CONF_TO, default=self._to[0][0]): sel(self._to),
                    vol.Required(CONF_START, default="06:00:00"): TimeSelector(),
                    vol.Required(CONF_END, default="23:00:00"): TimeSelector(),
                    vol.Required(CONF_COUNT, default=10): NumberSelector(
                        NumberSelectorConfig(min=1, max=20, step=1, mode=NumberSelectorMode.BOX)
                    ),
                }
            ),
        )
