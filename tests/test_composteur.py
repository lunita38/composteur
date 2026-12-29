"""Tests de Composteur : formulaires, capteurs, voies, mémoire en cas de 429."""

import contextlib
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from freezegun.api import FrozenDateTimeFactory
from homeassistant.config_entries import SOURCE_USER
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_time_changed

from custom_components.composteur import api
from custom_components.composteur import matching
from custom_components.composteur.const import DOMAIN

from . import samples

SIRI = (Path(__file__).parent / "fixtures" / "siri_et.xml").read_bytes()

MONTPARNASSE = [
    {"kind": "sncf", "id": "stop_area:SNCF:87391003", "name": "Paris Montparnasse Hall 1 - 2 (Paris)", "lon": 2.3198, "lat": 48.8409},
    {"kind": "idfm", "id": "STIF:StopArea:SP:71139:", "name": "Gare Montparnasse (Paris 14e)", "lon": 2.3207, "lat": 48.8412},
]
GARE_DE_LYON = [
    {"kind": "sncf", "id": "stop_area:SNCF:87686006", "name": "Paris Gare de Lyon (Paris)", "lon": 2.3735, "lat": 48.8449},
    {"kind": "idfm", "id": "STIF:StopArea:SP:73626:", "name": "Gare de Lyon (Paris 12e)", "lon": 2.3732, "lat": 48.8443},
    {"kind": "idfm", "id": "STIF:StopArea:SP:99999:", "name": "Gare de Lyon - Diderot", "lon": 2.3757, "lat": 48.8461},
]


def _places(query_to_results):
    async def places(self, query):
        return query_to_results.get(query, [])
    return places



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


def test_parse_disruptions_toutes_les_periodes():
    now = dt_util.now().replace(tzinfo=None)
    bulk = samples.disruptions_bulk(now)
    nav = samples.nav
    from datetime import timedelta

    d2 = next(d for d in bulk["disruptions"] if d["id"] == "d2")
    d2["applicationPeriods"] = [
        {"begin": nav(now - timedelta(days=20)), "end": nav(now - timedelta(days=19))},  # terminée : écartée
        {"begin": nav(now + timedelta(days=9)), "end": nav(now + timedelta(days=10))},
        {"begin": nav(now + timedelta(days=2)), "end": nav(now + timedelta(days=3))},
    ]
    out = api.parse_line_disruptions(bulk, "line:IDFM:C01384", now)
    p = next(x for x in out["perturbations"] if x["id"] == "d2")
    assert len(p["periodes"]) == 2
    assert p["periodes"][0]["debut"] < p["periodes"][1]["debut"]  # triées
    assert p["debut"] == p["periodes"][0]["debut"]  # la prochaine reste debut/fin
    d1 = next(x for x in out["perturbations"] if x["id"] == "d1")
    assert len(d1["periodes"]) == 1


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

    with (
        patch.object(api.SncfClient, "places", AsyncMock(return_value=MONTPARNASSE)),
        patch.object(api.PrimClient, "places", AsyncMock(return_value=MONTPARNASSE[1:])),
    ):
        await add("gare", [{"recherche": "Montparnasse"}, {"choix": "0"}])
    with patch.object(api.IdfmLignesClient, "lignes", AsyncMock(return_value=[("line:IDFM:C01384", "Métro 14")])):
        await add("ligne_idfm", [{"mode": "metro"}, {"choix": "line:IDFM:C01384"}])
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
        patch.object(api.PrimClient, "line_reports", AsyncMock(return_value=samples.line_reports(now_paris))),
        patch.object(
            api.IdfmLignesClient,
            "apparences",
            AsyncMock(
                return_value={
                    "C01384": {"ligne": "14", "couleur": "#62259d", "couleur_texte": "#ffffff", "reseau": "RATP", "type": "Métro"}
                }
            ),
        ),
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
        assert trafic.attributes["couleur"] == "#62259d" and trafic.attributes["type_ligne"] == "Métro"

        pannes = next(s for s in states.values() if "pannes" in s.attributes)
        assert pannes.state == "1"
        assert pannes.attributes["pannes"][0]["station"] == "Pont Cardinet"
        assert pannes.attributes["pannes"][0]["emplacement"] == "Quai E"

        gare = next(s for s in states.values() if s.attributes.get("stop_id") == "STIF:StopArea:SP:71139:")
        assert len(gare.attributes["departs"]) == 3
        assert gare.attributes["departs"][0]["couleur"] == "#62259d"  # couleur de la ligne, du référentiel ouvert
        assert er.async_get(hass).async_get(gare.entity_id).unique_id.endswith("_prochain_depart_idfm")

        trajet = next(s for s in states.values() if "trains" in s.attributes)
        t0 = trajet.attributes["trains"][0]
        assert t0["numero"] == "165802" and t0["retard"] == 7 and t0["voie"] == "4"  # voie du flux SNCF
        assert t0["messages"] == ["Retard dû à un incident"] and t0["statut"] == "retardé"
        assert trajet.attributes["voie"] == "4"

        gsncf = next(s for s in states.values() if s.attributes.get("stop_id") == "stop_area:SNCF:87391003")
        assert gsncf.attributes["departs"][0]["voie"] == "5" and gsncf.attributes["departs"][0]["numero"] == "8572"
        assert er.async_get(hass).async_get(gsncf.entity_id).unique_id.endswith("_prochain_depart_sncf")

        # Une seule gare ajoutée : un seul appareil, avec les départs IDFM, SNCF et les infos gare.
        dev = dr.async_get(hass)
        ent = er.async_get(hass)
        appareil = ent.async_get(gare.entity_id).device_id
        assert ent.async_get(gsncf.entity_id).device_id == appareil
        assert dev.async_get(appareil).name == "Paris Montparnasse"
        # L'appareil de la gare est rattaché à l'appareil principal (via_device_id, plus via_device).
        principal = next(d for d in dev.devices.values() if (DOMAIN, entry.entry_id) in d.identifiers)
        assert dev.async_get(appareil).via_device_id == principal.id

        infos = next(s for s in states.values() if "ascenseurs" in s.attributes)
        assert infos.state == "1"  # un ascenseur en panne
        assert infos.attributes["ascenseurs"][0]["etat"] == "KO"
        assert infos.attributes["services"] == ["Piano en libre service"]
        assert infos.attributes["proprete"]["taux"] == 94.8

        buttons = [s for s in states if s.startswith("button.")]
        assert len(buttons) == 6  # une par source : IDFM départs, trafic, ascenseurs, SNCF, SNCF voies, Gares & Connexions
        diag = [s for s in states.values() if s.attributes.get("refus_429") is not None]
        assert len(diag) == 6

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


def test_rapprochement_montparnasse_et_gare_de_lyon():
    gares = matching.grouper(MONTPARNASSE)
    assert len(gares) == 1
    assert gares[0]["name"] == "Paris Montparnasse"
    assert gares[0]["sncf"]["id"] == "stop_area:SNCF:87391003"
    assert gares[0]["idfm"]["id"] == "STIF:StopArea:SP:71139:"

    # L'arrêt de bus « Gare de Lyon - Diderot » partage le mot « lyon » et reste à moins de 800 m,
    # mais le vrai arrêt multimodal, plus proche, passe avant : il ne doit pas être pris pour lui.
    gares = matching.grouper(GARE_DE_LYON)
    liee = gares[0]
    assert liee["sncf"] and liee["idfm"]["id"] == "STIF:StopArea:SP:73626:"
    seul = gares[1]
    assert seul["sncf"] is None and seul["idfm"]["id"] == "STIF:StopArea:SP:99999:"


def test_rapprochement_refuse_le_trop_loin_et_les_noms_differents():
    loin = {"kind": "idfm", "id": "STIF:StopArea:SP:1:", "name": "Gare Montparnasse (Lyon)", "lon": 4.83, "lat": 45.76}
    autre = {"kind": "idfm", "id": "STIF:StopArea:SP:2:", "name": "Gare du Nord (Paris 10e)", "lon": 2.3207, "lat": 48.8412}
    gares = matching.grouper([MONTPARNASSE[0], loin, autre])
    assert gares[0]["sncf"] and gares[0]["idfm"] is None  # ni trop loin, ni un autre nom
    assert len(gares) == 3


def test_noms_propres():
    assert matching.nom_propre("Paris Montparnasse Hall 1 - 2 (Paris)") == "Paris Montparnasse"
    assert matching.nom_propre("Gare de Lyon (Paris 12e)") == "Gare de Lyon"
    assert matching.mots("Gare du Nord (Paris 10e)") == {"nord"}
    assert matching.mots("Paris Gare de Lyon") == matching.mots("Gare de Lyon (Paris 12e)") == {"lyon"}


def _ancienne(titre, kind, ident):
    from homeassistant.config_entries import ConfigSubentryData

    return ConfigSubentryData(
        data={"stop_id": ident, "name": titre}, subentry_type=kind, title=titre, unique_id=ident
    )


async def test_fusion_des_anciennes_gares(hass: HomeAssistant, freezer: FrozenDateTimeFactory):
    """Montparnasse (IDFM) et Gare de Lyon (IDFM + SNCF enregistrée par erreur avec un id IDFM) → 2 gares."""
    await hass.config.async_set_time_zone("Europe/Paris")
    freezer.move_to("2026-12-20T09:00:00+00:00")
    entry = MockConfigEntry(
        domain=DOMAIN,
        data={"prim_key": "p", "sncf_key": "s"},
        subentries_data=[
            _ancienne("Gare Montparnasse (Paris)", "gare_idfm", "STIF:StopArea:SP:71139:"),
            _ancienne("Gare de Lyon (Paris)", "gare_idfm", "STIF:StopArea:SP:73626:"),
            _ancienne("Gare de Lyon (Paris)", "gare_sncf", "stop_area:IDFM:73626"),
        ],
    )
    entry.add_to_hass(hass)
    resultats = {"Gare Montparnasse": MONTPARNASSE, "Gare de Lyon": GARE_DE_LYON}
    m = _mocks(dt_util.utcnow(), dt_util.now().replace(tzinfo=None, microsecond=0))
    with contextlib.ExitStack() as stack:
        for p in m:
            stack.enter_context(p)
        stack.enter_context(patch.object(api.SncfClient, "places", _places(resultats)))
        stack.enter_context(patch.object(api.PrimClient, "places", _places({})))
        await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done(wait_background_tasks=True)

    subs = list(entry.subentries.values())
    assert sorted(s.subentry_type for s in subs) == ["gare", "gare"]
    par_nom = {s.title: s.data for s in subs}
    assert set(par_nom) == {"Paris Montparnasse", "Paris Gare de Lyon"}
    assert par_nom["Paris Montparnasse"]["sncf_id"] == "stop_area:SNCF:87391003"
    assert par_nom["Paris Gare de Lyon"]["sncf_id"] == "stop_area:SNCF:87686006"
    assert par_nom["Paris Gare de Lyon"]["idfm_id"] == "STIF:StopArea:SP:73626:"
    # les trois anciennes sous-entrées ont disparu, leurs entités avec elles
    assert not [s for s in hass.states.async_all("sensor") if "gare_idfm" in str(s.attributes.get("type"))]
    assert await hass.config_entries.async_unload(entry.entry_id)


async def test_fusion_reportee_si_une_api_ne_repond_pas(hass: HomeAssistant, freezer: FrozenDateTimeFactory):
    """Pas de fusion à moitié : si la recherche échoue, les anciennes gares restent telles quelles."""
    await hass.config.async_set_time_zone("Europe/Paris")
    freezer.move_to("2026-12-20T09:00:00+00:00")
    entry = MockConfigEntry(
        domain=DOMAIN,
        data={"prim_key": "p", "sncf_key": "s"},
        subentries_data=[_ancienne("Gare Montparnasse (Paris)", "gare_idfm", "STIF:StopArea:SP:71139:")],
    )
    entry.add_to_hass(hass)
    m = _mocks(dt_util.utcnow(), dt_util.now().replace(tzinfo=None, microsecond=0))
    with contextlib.ExitStack() as stack:
        for p in m:
            stack.enter_context(p)
        stack.enter_context(patch.object(api.SncfClient, "places", AsyncMock(side_effect=api.ApiError("HTTP 500"))))
        stack.enter_context(patch.object(api.PrimClient, "places", AsyncMock(return_value=[])))
        await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done(wait_background_tasks=True)

    assert [s.subentry_type for s in entry.subentries.values()] == ["gare_idfm"]
    assert await hass.config_entries.async_unload(entry.entry_id)


async def test_ajout_gare_sans_cle_sncf(hass: HomeAssistant):
    """Avec la seule clé IDFM, la gare est proposée avec ses départs IDFM, sans promettre le reste."""
    from custom_components.composteur.config_flow import GareFlow

    entry = MockConfigEntry(domain=DOMAIN, data={"prim_key": "p"})
    entry.add_to_hass(hass)
    flow = GareFlow()
    flow.hass = hass
    flow.handler = (entry.entry_id, "gare")
    gares = matching.grouper(MONTPARNASSE)
    assert flow._libelle(gares[0]) == "Paris Montparnasse · IDFM"
    assert flow._utile(gares[0])

    entry2 = MockConfigEntry(domain=DOMAIN, data={"sncf_key": "s"})
    entry2.add_to_hass(hass)
    flow2 = GareFlow()
    flow2.hass = hass
    flow2.handler = (entry2.entry_id, "gare")
    assert flow2._libelle(gares[0]) == "Paris Montparnasse · SNCF + infos gare"


async def test_ajout_trajet_aller_retour(hass: HomeAssistant):
    with patch("custom_components.composteur.config_flow._check_keys", AsyncMock(return_value={})):
        result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
        result = await hass.config_entries.flow.async_configure(result["flow_id"], {"prim_key": "", "sncf_key": "sncf-test"})
    entry = result["result"]
    await hass.async_block_till_done()
    paris = [("stop_area:SNCF:87391003", "Paris Montparnasse")]
    dreux = [("stop_area:SNCF:87393009", "Dreux")]
    with patch.object(api.SncfClient, "search", AsyncMock(side_effect=lambda q: dreux if q == "Dreux" else paris)):
        res = await hass.config_entries.subentries.async_init((entry.entry_id, "trajet_sncf"), context={"source": SOURCE_USER})
        res = await hass.config_entries.subentries.async_configure(res["flow_id"], {"depart": "Dreux", "arrivee": "Paris"})
        res = await hass.config_entries.subentries.async_configure(
            res["flow_id"],
            {
                "from_id": "stop_area:SNCF:87393009", "to_id": "stop_area:SNCF:87391003",
                "start_time": "06:00:00", "end_time": "23:00:00", "count": 5, "retour": True,
            },
        )
    assert res["type"] is FlowResultType.CREATE_ENTRY
    await hass.async_block_till_done()
    titres = sorted(s.title for s in entry.subentries.values())
    assert titres == ["Dreux → Paris Montparnasse (06:00-23:00)", "Paris Montparnasse → Dreux (06:00-23:00)"]


def test_lignes_triees_et_sans_doublon():
    rows = [
        {"id_line": "C01375", "shortname_line": "5", "name_line": "5"},
        {"id_line": "C01371", "shortname_line": "1", "name_line": "1"},
        {"id_line": "C01380", "shortname_line": "10", "name_line": "10"},
        {"id_line": "C01386", "shortname_line": "3B", "name_line": "3B"},
        {"id_line": "C01373", "shortname_line": "3", "name_line": "3"},
    ]
    assert [lib for _, lib in api.parse_lignes(rows, "metro")] == ["Métro 1", "Métro 3", "Métro 3B", "Métro 5", "Métro 10"]
    assert api.parse_lignes(rows[:1], "metro")[0][0] == "line:IDFM:C01375"  # id attendu par l'info trafic

    ter = [{"id_line": "C01744", "shortname_line": "TER"}, {"id_line": "C01745", "shortname_line": "TER"}]
    assert [lib for _, lib in api.parse_lignes(ter, "autre")] == ["TER (C01744)", "TER (C01745)"]

    # Bus : le numéro tapé arrive en tête, puis le réseau distingue les homonymes.
    bus = [
        {"id_line": "C02866", "shortname_line": "723", "networkname": "Marne et Brie"},
        {"id_line": "C01107", "shortname_line": "72", "networkname": "La Défense - Saint Cloud"},
    ]
    assert [lib for _, lib in api.parse_lignes(bus, "bus", "72")] == ["Bus 72", "Bus 723"]
    # Deux bus de même numéro : le réseau les distingue.
    homonymes = [
        {"id_line": "C1", "shortname_line": "91", "networkname": "Seine Orly"},
        {"id_line": "C2", "shortname_line": "91", "networkname": "Autre réseau"},
    ]
    assert [lib for _, lib in api.parse_lignes(homonymes, "bus")] == ["Bus 91 · Autre réseau", "Bus 91 · Seine Orly"]


async def test_ajout_ligne_de_bus(hass: HomeAssistant):
    with patch("custom_components.composteur.config_flow._check_keys", AsyncMock(return_value={})):
        result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
        result = await hass.config_entries.flow.async_configure(result["flow_id"], {"prim_key": "prim", "sncf_key": ""})
    entry = result["result"]
    await hass.async_block_till_done()
    lignes = AsyncMock(return_value=[("line:IDFM:C01107", "Bus 72")])
    with patch.object(api.IdfmLignesClient, "lignes", lignes):
        res = await hass.config_entries.subentries.async_init((entry.entry_id, "ligne_idfm"), context={"source": SOURCE_USER})
        res = await hass.config_entries.subentries.async_configure(res["flow_id"], {"mode": "bus"})
        assert res["step_id"] == "bus"  # le bus se cherche par numéro
        res = await hass.config_entries.subentries.async_configure(res["flow_id"], {"numero": "72"})
        res = await hass.config_entries.subentries.async_configure(res["flow_id"], {"choix": "line:IDFM:C01107"})
    lignes.assert_awaited_with("bus", "72")
    assert res["type"] is FlowResultType.CREATE_ENTRY and res["title"] == "Bus 72"
    sub = next(iter(entry.subentries.values()))
    assert sub.data["line_id"] == "line:IDFM:C01107"


def test_identifiants_gares_sncf_de_formes_variees():
    """Vu chez Luna : les gares SNCF ont des identifiants stop_area:SNC:FR::LMU:… (pas seulement stop_area:SNCF:…)."""
    from custom_components.composteur.api import parse_gare_candidates

    objs = [
        {"id": "stop_area:SNC:FR::LMU:95203eb0-cb0a-11e8-8bfa-f784c1c7c611:", "name": "Paris Montparnasse"},
        {"id": "stop_area:IDFM:411493", "name": "Dreux"},
        {"id": "autre:chose", "name": "Ignoré"},
    ]
    out = parse_gare_candidates(objs)
    assert [c["kind"] for c in out] == ["sncf", "idfm"]
    assert out[0]["id"].startswith("stop_area:SNC:FR::LMU:")
    assert out[1]["raw_id"] == "stop_area:IDFM:411493"


async def test_completer_sncf_par_position():
    """Vu chez Luna : la recherche « Paris Gare de Lyon » ne renvoie que l'arrêt IDFM ; la SNCF est trouvée autour."""
    from custom_components.composteur.matching import completer_sncf, grouper

    idfm = {"kind": "idfm", "id": "STIF:StopArea:SP:73626:", "name": "Gare de Lyon", "lon": 2.3735, "lat": 48.8449}
    voisins = [
        {"kind": "sncf", "id": "stop_area:SNC:FR::LMU:abc:", "name": "Paris Gare de Lyon Hall 1 - 2 (Paris)", "lon": 2.3737, "lat": 48.8446},
        {"kind": "sncf", "id": "stop_area:SNC:FR::LMU:def:", "name": "Paris Austerlitz", "lon": 2.366, "lat": 48.8420},
    ]

    async def proches(lon, lat):
        return voisins

    gares = grouper(await completer_sncf([idfm], proches))
    assert gares[0]["sncf"]["id"] == "stop_area:SNC:FR::LMU:abc:"
    assert gares[0]["idfm"]["id"] == "STIF:StopArea:SP:73626:"
    assert len(gares) == 1


async def test_completer_sncf_gare_de_lyon_sous_identifiant_idfm():
    """Journal de Luna : dans la couverture SNCF, Gare de Lyon n'existe que comme stop_area:IDFM:73626."""
    from custom_components.composteur.matching import completer_sncf, grouper

    idfm = {
        "kind": "idfm", "id": "STIF:StopArea:SP:73626:", "raw_id": "stop_area:IDFM:73626", "via": "sncf",
        "name": "Gare de Lyon (Paris)", "lon": 2.3751, "lat": 48.8445,
    }

    async def proches(lon, lat):
        return [{"kind": "sncf", "id": "stop_area:SNC:FR::LMU:9558:", "name": "Paris Austerlitz (Paris)", "lon": 2.366, "lat": 48.842}]

    gares = grouper(await completer_sncf([idfm], proches))
    assert len(gares) == 1
    assert gares[0]["sncf"]["id"] == "stop_area:IDFM:73626"
    assert gares[0]["idfm"]["id"] == "STIF:StopArea:SP:73626:"


def test_departs_sncf_avec_les_details():
    """Les champs que le tableau SNCF de Luna lisait dans la réponse brute sont conservés."""
    from custom_components.composteur.api import parse_departures

    data = {
        "disruptions": [
            {"id": "d1", "status": "active", "severity": {"effect": "SIGNIFICANT_DELAYS", "name": "Retard"},
             "messages": [{"text": "<p>Retard de 20 min</p>"}]},
            {"id": "d2", "status": "past", "severity": {"effect": "NO_SERVICE"}, "messages": []},
        ],
        "departures": [
            {
                "display_informations": {
                    "commercial_mode": "TGV INOUI", "network": "SNCF Voyageurs", "code": "6603", "name": "6603",
                    "direction": "Grenoble (Grenoble)", "trip_short_name": "6603", "equipments": ["has_bike_accepted"],
                    "links": [{"type": "disruption", "rel": "disruptions", "id": "d1"}, {"type": "disruption", "rel": "disruptions", "id": "d2"}],
                },
                "stop_point": {"name": "Paris Gare de Lyon Hall 1 & 2", "codes": [{"type": "UIC", "value": "0087686006"}]},
                "route": {"physical_modes": [{"co2_emission_rate": {"value": 1.9}}]},
                "stop_date_time": {
                    "departure_date_time": "20261220T203000", "base_departure_date_time": "20261220T201000",
                    "data_freshness": "realtime", "additional_informations": [],
                },
            }
        ],
    }
    [dep] = parse_departures(data)
    assert dep["retard"] == 20 and dep["numero"] == "6603" and dep["destination"] == "Grenoble"
    assert dep["hall"] == "Paris Gare de Lyon Hall 1 & 2" and dep["velo"] is True and dep["co2"] == 1.9
    assert dep["reseau"] == "SNCF Voyageurs" and dep["perturbation"] is True
    assert [p["id"] for p in dep["perturbations"]] == ["d1"]  # la perturbation passée est écartée
    assert dep["perturbations"][0]["messages"] == ["Retard de 20 min"]


def test_suivi_train_par_numero():
    """Un train de nuit : heures qui repassent minuit, retard = temps réel − horaire de base."""
    from datetime import date

    from custom_components.composteur.api import parse_train

    def vj(heures):
        return {"vehicle_journeys": [{"id": "vj1", "display_informations": {"commercial_mode": "INTERCITES de nuit"},
                "stop_times": [{"stop_point": {"id": f"sp{i}", "name": n, "coord": {"lon": str(5 + i), "lat": "44.5"}}, "arrival_time": a, "departure_time": d}
                               for i, (n, a, d) in enumerate(heures)]}]}

    base = vj([("Gap", "213000", "213000"), ("Valence", "235500", "000100"), ("Paris Austerlitz", "075300", "075300")])
    reel = vj([("Gap", "213000", "213000"), ("Valence", "001500", "002100"), ("Paris Austerlitz", "081300", "081300")])
    suivi = parse_train("5790", date(2026, 12, 27), reel, base)
    assert suivi["numero"] == "5790" and suivi["retard_arrivee"] == 20 and suivi["retard_max"] == 20
    assert suivi["arrets"][0]["retard"] == 0
    assert (suivi["arrets"][1]["lon"], suivi["arrets"][1]["lat"]) == (6.0, 44.5)
    assert suivi["arrets"][2]["arrivee_prevue"] == "2026-12-28T07:53:00"
    assert suivi["arrets"][2]["arrivee"] == "2026-12-28T08:13:00"
    assert parse_train("5790", date(2026, 12, 27), {}, {}) is None


async def test_404_sans_resultat_n_est_pas_une_erreur():
    """Navitia répond 404 « no_solution » quand rien ne correspond : liste vide, pas d'erreur."""
    from unittest.mock import MagicMock

    from custom_components.composteur import api

    def reponse(status, payload):
        resp = MagicMock(status=status)
        resp.json = AsyncMock(return_value=payload)
        ctx = MagicMock()
        ctx.__aenter__ = AsyncMock(return_value=resp)
        ctx.__aexit__ = AsyncMock(return_value=False)
        return ctx

    session = MagicMock()
    session.get = MagicMock(return_value=reponse(404, {"error": {"id": "no_solution"}}))
    assert await api._Client(session)._get("https://x") == {"error": {"id": "no_solution"}}
    session.get = MagicMock(return_value=reponse(404, {"error": {"id": "autre"}}))
    with pytest.raises(api.ApiError):
        await api._Client(session)._get("https://x")


async def test_quota_sncf_compte_et_met_en_pause(hass: HomeAssistant):
    """Au quota ou après un 429, les requêtes ne partent plus ; la pause est bornée."""
    from custom_components.composteur.quota import ApiQuota, QuotaError, fin_de_pause

    q = ApiQuota(hass, "e1", 2)
    q.acquerir()
    q.acquerir()
    assert q.utilisees == 2 and q.restantes == 0 and q.en_pause
    with pytest.raises(QuotaError):
        q.acquerir()

    q = ApiQuota(hass, "e2", 10)
    assert not q.en_pause
    q.pause("120")
    assert q.en_pause and q.pause_jusqua is not None
    with pytest.raises(QuotaError):
        q.acquerir()

    now = datetime(2026, 12, 27, 12, 0)
    assert fin_de_pause("90", now) == now + timedelta(seconds=90)
    assert fin_de_pause("0", now) == now + timedelta(minutes=1)
    assert fin_de_pause("999999", now) == now + timedelta(hours=24)
    assert fin_de_pause(None, now) == now + timedelta(minutes=15)


def test_suivi_train_lien_et_retard_des_perturbations():
    """Le trajet se retrouve dans l'horaire d'une gare ; le retard vient aussi des perturbations."""
    from datetime import date

    from custom_components.composteur.api import _lien_trajet, parse_train

    item = {"display_informations": {"trip_short_name": "5790"},
            "stop_date_time": {"links": [{"type": "vehicle_journey", "id": "vehicle_journey:SNCF:2026-12-27:5790"}]}}
    assert _lien_trajet(item) == "vehicle_journey:SNCF:2026-12-27:5790"
    assert _lien_trajet({"links": [{"type": "route", "id": "r"}]}) == ""
    from custom_components.composteur.api import _ids_perturbations

    assert _ids_perturbations({"display_informations": {"links": [{"type": "disruption", "id": "d9"}]}}) == {"d9"}

    vj = {"vehicle_journeys": [{"id": "v", "stop_times": [
        {"stop_point": {"id": "a", "name": "Gap"}, "arrival_time": "213000", "departure_time": "213000"},
        {"stop_point": {"id": "b", "name": "Paris Austerlitz"}, "arrival_time": "075300", "departure_time": "075300"}]}],
        "disruptions": [{"id": "d1", "status": "active", "severity": {"effect": "SIGNIFICANT_DELAYS"},
                         "impacted_objects": [{"impacted_stops": [
                             {"stop_point": {"name": "Paris Austerlitz"}, "stop_time_effect": "delayed",
                              "base_arrival_time": "075300", "amended_arrival_time": "081300"}]}]}]}
    suivi = parse_train("5790", date(2026, 12, 27), vj, vj)
    assert suivi["retard_arrivee"] == 20 and suivi["arrets"][0]["retard"] == 0


def test_parse_apparences():
    rows = [
        {"id_line": "C01122", "shortname_line": "91", "colourweb_hexa": "dc9600", "textcolourweb_hexa": "000000"},
        {"id_line": "C01384", "shortname_line": "14", "colourweb_hexa": "", "textcolourweb_hexa": None},
        {"id_line": "", "shortname_line": "x"},
    ]
    assert api.parse_apparences(rows) == {
        "C01122": {"ligne": "91", "couleur": "#dc9600", "couleur_texte": "#000000", "reseau": "", "type": ""},
        "C01384": {"ligne": "14", "couleur": "", "couleur_texte": "", "reseau": "", "type": ""},
    }


def test_trains_partis_gardes_six_heures():
    from datetime import datetime
    from types import SimpleNamespace

    from custom_components.composteur.coordinator import SncfCoordinator

    def train(dep, arr, num):
        return {"depart": dep, "depart_prevu": dep, "arrivee": arr, "numero": num}

    ancien = [
        train("2026-12-20T09:00:00", "2026-12-20T10:00:00", "a"),  # arrivé il y a plus de 6 h : oublié
        train("2026-12-20T14:00:00", "2026-12-20T15:00:00", "b"),  # arrivé : gardé
        train("2026-12-20T15:30:00", "2026-12-20T16:30:00", "c"),  # en route : gardé
        train("2026-12-20T16:05:00", "2026-12-20T17:00:00", "d"),  # revient dans la réponse : une seule fois
    ]
    courants = [train("2026-12-20T16:05:00", "2026-12-20T17:05:00", "d"), train("2026-12-20T17:00:00", "2026-12-20T18:00:00", "e")]
    me = SimpleNamespace(data={"sid": {"donnees": ancien}})
    out = SncfCoordinator._avec_passes(me, SimpleNamespace(subentry_id="sid"), courants, datetime(2026, 12, 20, 16, 10))
    assert [t["numero"] for t in out] == ["b", "c", "d", "e"]
    assert out[2]["arrivee"] == "2026-12-20T17:05:00"  # la réponse fraîche l'emporte


def test_parse_ascenseurs():
    now = datetime(2026, 12, 20, 12, 0, 0)

    def d(texte, debut, fin="20271009T000000", tags=("Ascenseur",), nom="", ref="GARES_CONNEXIONS_elevator_1"):
        return {
            "tags": list(tags),
            "reference": ref,
            "application_periods": [{"begin": debut, "end": fin}],
            "messages": [{"text": texte, "channel": {"types": ["web"]}}],
            "impacted_objects": [{"pt_object": {"id": "stop_area:IDFM:1", "name": nom}}] if nom else [],
        }

    data = {
        "disruptions": [
            d("GARE DE LYON Panne de l'ascenseur situé Salle d'accès <> Quai N, direction Grandes Lignes", "20261001T080000"),
            d("GARE DE LYON Panne de l'ascenseur situé Salle d'accès <> Quai N, direction Grandes Lignes", "20261001T080000"),  # doublon
            d("Pont Cardinet Panne de l'ascenseur situé Quai E, jusqu'au 2026-12-01", "20261001T080000"),  # date dépassée
            d("X Panne de l'ascenseur situé Quai A", "20250101T080000", fin="20251231T000000"),  # période finie
            d("Travaux", "20261001T080000", tags=("Travaux",)),  # pas un ascenseur
            d("Y Panne de l'ascenseur situé Hall", "20261101T080000", nom="Saint-Ouen (Saint-Ouen)", ref="RATP_elevator_2"),
        ]
    }
    out = api.parse_ascenseurs(data, now)
    assert [(p["station"], p["emplacement"], p["direction"], p["source"]) for p in out] == [
        ("Gare De Lyon", "Salle d'accès ↔ Quai N", "Grandes Lignes", "Gares & Connexions"),
        ("Saint-Ouen", "Hall", "", "RATP"),
    ]
    assert out[0]["debut"] == "2026-10-01T08:00:00"


def test_creneau_de_trajet():
    from datetime import datetime, time

    from custom_components.composteur.coordinator import _creneau

    d = datetime
    # Créneau normal : en cours, puis fini (demain).
    assert _creneau(d(2026, 12, 26, 9), time(6), time(23)) == (d(2026, 12, 26, 6), d(2026, 12, 26, 23))
    assert _creneau(d(2026, 12, 26, 23, 30), time(6), time(23)) == (d(2026, 12, 27, 6), d(2026, 12, 27, 23))
    # Créneau qui passe minuit : le soir (jusqu'à demain 2 h), après minuit (depuis hier 22 h), en journée (ce soir).
    assert _creneau(d(2026, 12, 26, 23), time(22), time(2)) == (d(2026, 12, 26, 22), d(2026, 12, 27, 2))
    assert _creneau(d(2026, 12, 27, 1), time(22), time(2)) == (d(2026, 12, 26, 22), d(2026, 12, 27, 2))
    assert _creneau(d(2026, 12, 26, 12), time(22), time(2)) == (d(2026, 12, 26, 22), d(2026, 12, 27, 2))


def test_voies_chemin_osm_et_sncf():
    """Le plus court chemin suit les voies ; ligne droite si les gares sont loin de tout tronçon."""
    from custom_components.composteur.voies import chemin, chemin_osm

    # Un « L » : A (0,0) → coin (0,0.1) → B (0.1,0.1), plus une impasse.
    ways = [
        {"nodes": [1, 2], "geometry": [{"lon": 0.0, "lat": 0.0}, {"lon": 0.0, "lat": 0.1}]},
        {"nodes": [2, 3], "geometry": [{"lon": 0.0, "lat": 0.1}, {"lon": 0.1, "lat": 0.1}]},
        {"nodes": [2, 4], "geometry": [{"lon": 0.0, "lat": 0.1}, {"lon": -0.1, "lat": 0.1}]},
    ]
    voie = chemin_osm(ways, (0.0, 0.0), (0.1, 0.1))
    assert voie[0] == [0.0, 0.0] and voie[-1] == [0.1, 0.1] and [0.0, 0.1] in voie
    assert chemin_osm(ways, (5.0, 5.0), (0.1, 0.1)) is None  # gare à des centaines de km du réseau
    assert chemin_osm([], (0.0, 0.0), (0.1, 0.1)) is None

    # SNCF : deux tronçons séparés par un trou de ~1 km, comblé en ligne droite.
    troncons = [[(0.0, 0.0), (0.0, 0.05)], [(0.0, 0.06), (0.0, 0.1)]]
    voie = chemin(troncons, (0.0, 0.0), (0.0, 0.1))
    assert voie[0] == [0.0, 0.0] and voie[-1] == [0.0, 0.1] and [0.0, 0.05] in voie and [0.0, 0.06] in voie


def test_voie_arrivee_du_flux_siri():
    voies = api.parse_siri_platforms(SIRI)
    assert voies["8572|87672253|arrivee"] == "2"  # Orthez : voie d'arrivée annoncée
    assert voies["8572|87672253"] == "2"
    assert "8572|87671008|arrivee" not in voies  # terminus : le flux n'annonce rien


def test_arrets_intermediaires_du_trajet():
    def st(nom, h):
        return {"stop_point": {"name": nom}, "arrival_date_time": h, "base_arrival_date_time": "20261220T100000"}

    section = {"stop_date_times": [st("Dreux", "20261220T090000"), st("Houdan", "20261220T100500"), st("Plaisir", "20261220T101500"), st("Paris", "20261220T110000")]}
    arrets = api._arrets_intermediaires([section, {"stop_date_times": [st("A", "20261220T090000")]}])
    assert [a["nom"] for a in arrets] == ["Houdan", "Plaisir"]
    assert arrets[0] == {"nom": "Houdan", "heure": "2026-12-20T10:05:00", "prevue": "2026-12-20T10:00:00"}
