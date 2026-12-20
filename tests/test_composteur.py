"""Tests de Composteur : formulaires, capteurs, voies, mémoire en cas de 429."""

import contextlib
from datetime import timedelta
from pathlib import Path
from unittest.mock import AsyncMock, patch

from freezegun.api import FrozenDateTimeFactory
from homeassistant.config_entries import SOURCE_USER
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import async_fire_time_changed

from custom_components.composteur import api
from custom_components.composteur.const import DOMAIN

from . import samples

SIRI = (Path(__file__).parent / "fixtures" / "siri_et.xml").read_bytes()


def test_parse_stop_monitoring():
    now = dt_util.utcnow()
    rows = api.parse_stop_monitoring(samples.stop_monitoring(now))
    assert [r["mode"] for r in rows] == ["metro", "rer", "train"]
    train = rows[-1]
    assert train["numero"] == "164887" and train["voie"] == "12" and train["mission"] == "DIPI"
    assert rows[0]["voie"] == ""  # « unknown » n'est pas une voie


def test_parse_disruptions():
    now = dt_util.now().replace(tzinfo=None)
    out = api.parse_line_disruptions(samples.disruptions_bulk(now), "line:IDFM:C01384", now)
    ids = [p["id"] for p in out["perturbations"]]
    assert ids == ["d1", "d3", "d2"]  # en cours d'abord, l'ancienne (d4) est écartée
    assert out["perturbations"][0]["message"] == "Trafic réduit\nentre Olympiades et Châtelet"
    assert out["perturbations"][1]["ascenseur"] is True
    assert out["perturbations"][1]["arrets"] == ["Olympiades"]


def test_parse_siri_platforms():
    voies = api.parse_siri_platforms(SIRI)
    assert voies["8572|87391003"] == "5"
    assert voies["165802|87393488"] == "4"


async def _setup(hass: HomeAssistant):
    with patch("custom_components.composteur.config_flow._check_keys", AsyncMock(return_value={})):
        result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
        assert result["type"] is FlowResultType.FORM
        result = await hass.config_entries.flow.async_configure(
            result["flow_id"], {"prim_key": "prim-test", "sncf_key": "sncf-test"}
        )
    assert result["type"] is FlowResultType.CREATE_ENTRY
    entry = result["result"]
    await hass.async_block_till_done()

    async def add(kind: str, steps: list[dict]):
        res = await hass.config_entries.subentries.async_init((entry.entry_id, kind), context={"source": SOURCE_USER})
        for data in steps:
            res = await hass.config_entries.subentries.async_configure(res["flow_id"], data)
        assert res["type"] is FlowResultType.CREATE_ENTRY, res
        await hass.async_block_till_done()

    await add("gare_idfm", [{"recherche": "x", "manuel": True}, {"stop_id": "STIF:StopArea:SP:71139:", "name": "Montparnasse"}])
    await add("ligne_idfm", [{"recherche": "x", "manuel": True}, {"line_id": "line:IDFM:C01384", "name": "Métro 14"}])
    await add("gare_sncf", [{"recherche": "x", "manuel": True}, {"stop_id": "stop_area:SNC:FR::LMU:mp:", "name": "Paris Montparnasse"}])
    with patch.object(api.SncfClient, "search", AsyncMock(return_value=[("stop_area:SNC:dreux", "Dreux")])):
        await add(
            "trajet_sncf",
            [
                {"depart": "Dreux", "arrivee": "Dreux"},
                {"from_id": "stop_area:SNC:dreux", "to_id": "stop_area:SNC:dreux", "start_time": "00:00:00",
                 "end_time": "23:59:59", "count": 5},
            ],
        )
    return entry


def _mocks(now_utc, now_paris, siri=SIRI):
    return (
        patch.object(api.PrimClient, "stop_monitoring", AsyncMock(return_value=api.parse_stop_monitoring(samples.stop_monitoring(now_utc)))),
        patch.object(api.PrimClient, "disruptions_bulk", AsyncMock(return_value=samples.disruptions_bulk(now_paris))),
        patch.object(api.SncfClient, "_get", AsyncMock(side_effect=lambda url, *a, **k: samples.sncf_journeys(now_paris) if "journeys" in url else samples.sncf_departures(now_paris))),
        patch("custom_components.composteur.coordinator.fetch_siri_et", AsyncMock(return_value=siri)),
        patch.object(api.SncfClient, "stop_area_coord", AsyncMock(return_value=(2.3200, 48.8400))),
        patch.object(
            api.GaresConnexionsClient,
            "resolve_point",
            AsyncMock(return_value=("gare-uuid-1", "PMP", ["87391003"])),
        ),
        patch.object(api.GaresConnexionsClient, "ascenseurs", AsyncMock(return_value=[{"libelle": "Ascenseur A", "localisation": "Hall 1", "etat": "KO"}])),
        patch.object(api.GaresConnexionsClient, "horaires", AsyncMock(return_value={"Lundi": {"normal": "05:00-01:15", "ferie": "05:00-01:15"}})),
        patch.object(api.GaresConnexionsClient, "guichets", AsyncMock(return_value=[{"type": "Guichet", "cb": True, "especes": True, "cheque": False}])),
        patch.object(api.GaresConnexionsClient, "services", AsyncMock(return_value=["Piano en libre service"])),
        patch.object(api.GaresConnexionsClient, "accessibilite", AsyncMock(return_value=["Toilettes adaptées"])),
        patch.object(api.GaresConnexionsClient, "proprete", AsyncMock(return_value={"mois": "2026-11", "taux": 94.8, "observations": 128435})),
    )


async def test_full_setup(hass: HomeAssistant, freezer: FrozenDateTimeFactory):
    await hass.config.async_set_time_zone("Europe/Paris")
    freezer.move_to("2026-12-20T09:00:00+00:00")  # 10 h à Paris, hors pause de nuit
    now_utc = dt_util.utcnow()
    now_paris = dt_util.now().replace(tzinfo=None, microsecond=0)
    m = _mocks(now_utc, now_paris)
    with contextlib.ExitStack() as stack:
        for p in m:
            stack.enter_context(p)
        entry = await _setup(hass)
        # Les toutes premières actualisations sont des tâches de fond (ne bloquent pas le démarrage) :
        # il faut les attendre explicitement pour un état déterministe dans le test.
        await hass.async_block_till_done(wait_background_tasks=True)
        states = {s.entity_id: s for s in hass.states.async_all() if s.entity_id.split(".")[0] in ("sensor", "button")}

        trafic = next(s for s in states.values() if s.attributes.get("line_id") == "line:IDFM:C01384")
        assert trafic.state == "Perturbé"
        assert trafic.attributes["en_cours"] == 1 and trafic.attributes["a_venir"] == 1
        assert trafic.attributes["ascenseurs_en_panne"] == 1

        gare = next(s for s in states.values() if s.attributes.get("stop_id") == "STIF:StopArea:SP:71139:")
        assert len(gare.attributes["departs"]) == 3

        trajet = next(s for s in states.values() if "trains" in s.attributes)
        t0 = trajet.attributes["trains"][0]
        assert t0["numero"] == "165802" and t0["retard"] == 7 and t0["voie"] == "4"  # voie du flux SNCF
        assert t0["messages"] == ["Retard dû à un incident"] and t0["statut"] == "retardé"
        assert trajet.attributes["voie"] == "4"

        gsncf = next(s for s in states.values() if s.attributes.get("stop_id") == "stop_area:SNC:FR::LMU:mp:")
        assert gsncf.attributes["departs"][0]["voie"] == "5" and gsncf.attributes["departs"][0]["numero"] == "8572"

        infos = next(s for s in states.values() if "ascenseurs" in s.attributes)
        assert infos.state == "1"  # un ascenseur en panne
        assert infos.attributes["ascenseurs"][0]["etat"] == "KO"
        assert infos.attributes["services"] == ["Piano en libre service"]
        assert infos.attributes["proprete"]["taux"] == 94.8

        buttons = [s for s in states if s.startswith("button.")]
        assert len(buttons) == 5  # une par source : IDFM départs, IDFM trafic, SNCF, SNCF voies, Gares & Connexions
        diag = [s for s in states.values() if s.attributes.get("refus_429") is not None]
        assert len(diag) == 5

    # 429 : la dernière réponse reste, marquée « mémorisée »
    with patch.object(api.PrimClient, "disruptions_bulk", AsyncMock(side_effect=api.RateLimitError("HTTP 429"))):
        coord = entry.runtime_data.coordinators["idfm_trafic"]
        await coord.async_force_refresh()
        await hass.async_block_till_done()
        trafic = hass.states.get(trafic.entity_id)
        assert trafic.state == "Perturbé"
        assert trafic.attributes["memorise"] is True
        assert coord.refus_429 == 1

    # bouton : l'appui relance la source
    with contextlib.ExitStack() as stack:
        cms = [stack.enter_context(p) for p in m]
        sm = cms[0]
        btn = next(b for b in buttons if "idfm" in b and "depart" in b)
        await hass.services.async_call("button", "press", {"entity_id": btn}, blocking=True)
        await hass.async_block_till_done()
        assert sm.await_count >= 1

    assert await hass.config_entries.async_unload(entry.entry_id)


async def test_night_pause(hass: HomeAssistant, freezer: FrozenDateTimeFactory):
    await hass.config.async_set_time_zone("Europe/Paris")
    freezer.move_to("2026-12-20T09:00:00+00:00")
    m = _mocks(dt_util.utcnow(), dt_util.now().replace(tzinfo=None, microsecond=0))
    with contextlib.ExitStack() as stack:
        cms = [stack.enter_context(p) for p in m]
        sm = cms[0]
        entry = await _setup(hass)
        await hass.async_block_till_done(wait_background_tasks=True)
        calls = sm.await_count
        freezer.move_to("2026-12-21T01:30:00+00:00")  # 2 h 30 à Paris
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=10))
        await hass.async_block_till_done()
        assert sm.await_count == calls  # pas d'appel la nuit
    assert await hass.config_entries.async_unload(entry.entry_id)


def test_filtre_uic_multivalue():
    """« codes_uic » est multivalué : seul « in (…) » filtre ces jeux de données."""
    assert api._in("uic", ["87686030", "87686006"], "00") == (
        "uic in ('0087686030', '0087686006')"
    )
    assert api._in("gare_code_uic", ["87686006"]) == "gare_code_uic in ('87686006')"
    # Une apostrophe est doublée, pas injectée.
    assert api._in("uic", ["a'b"]) == "uic in ('a''b')"
