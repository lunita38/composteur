"""Constantes de Composteur."""

from __future__ import annotations

import json
from pathlib import Path

DOMAIN = "composteur"
VERSION: str = json.loads((Path(__file__).parent / "manifest.json").read_text(encoding="utf-8"))["version"]
CARDS_URL = "/composteur/composteur-cards.js"

# Clés d'API (entrée principale)
CONF_PRIM_KEY = "prim_key"
CONF_SNCF_KEY = "sncf_key"

# Options
CONF_IDFM_DEPARTS_INTERVAL = "idfm_departs_interval"
CONF_IDFM_TRAFIC_INTERVAL = "idfm_trafic_interval"
CONF_IDFM_ASCENSEURS_INTERVAL = "idfm_ascenseurs_interval"
CONF_SNCF_INTERVAL = "sncf_interval"
CONF_SNCF_DAILY_QUOTA = "sncf_daily_quota"
CONF_VOIES = "voies_source"
CONF_NIGHT_PAUSE = "night_pause"
CONF_NIGHT_START = "night_start"
CONF_NIGHT_END = "night_end"
CONF_GARES_INFOS_INTERVAL = "gares_infos_interval"

DEFAULT_IDFM_DEPARTS_INTERVAL = 5  # minutes : reste sous le quota PRIM par défaut (1000/j) avec 3-4 gares et la pause de nuit
DEFAULT_IDFM_TRAFIC_INTERVAL = 5  # minutes
DEFAULT_IDFM_ASCENSEURS_INTERVAL = 60  # minutes : un appel par ligne suivie, les pannes changent lentement
DEFAULT_SNCF_INTERVAL = 5  # minutes
DEFAULT_SNCF_DAILY_QUOTA = 5000  # requêtes par jour d'une clé SNCF gratuite
DEFAULT_VOIES = "osm"  # tracé des voies dans suivi_train : osm, sncf ou droite
DEFAULT_GARES_INFOS_INTERVAL = 120  # minutes : infos Gares & Connexions, surtout statiques (sans clé, sans quota)
DEFAULT_NIGHT_START = "01:00:00"
DEFAULT_NIGHT_END = "05:00:00"

# Types de sous-entrées
SUB_GARE = "gare"  # une gare : IDFM + SNCF + infos gare, d'un seul ajout
SUB_GARE_IDFM = "gare_idfm"  # ancien type, fusionné en « gare » au démarrage
SUB_LIGNE_IDFM = "ligne_idfm"
SUB_TRAJET_SNCF = "trajet_sncf"
SUB_GARE_SNCF = "gare_sncf"  # ancien type, fusionné en « gare » au démarrage

# Données des sous-entrées
CONF_STOP_ID = "stop_id"  # IDFM : STIF:StopArea:SP:71139:
CONF_IDFM_ID = "idfm_id"  # gare unifiée : STIF:StopArea:SP:71139: (ou vide)
CONF_SNCF_ID = "sncf_id"  # gare unifiée : stop_area:SNCF:87391003 (ou vide)
CONF_LON = "lon"
CONF_LAT = "lat"
CONF_LINE_ID = "line_id"  # IDFM : line:IDFM:C01384
CONF_FROM = "from_id"  # SNCF : stop_area:SNCF:87...
CONF_TO = "to_id"
CONF_FROM_NAME = "from_name"
CONF_TO_NAME = "to_name"
CONF_START = "start_time"
CONF_END = "end_time"
CONF_NAME = "name"
CONF_MODES = "modes"
CONF_COUNT = "count"

# Sources (une par coordinateur, un bouton « Actualiser » chacune)
SRC_IDFM_DEPARTS = "idfm_departs"
SRC_IDFM_TRAFIC = "idfm_trafic"
SRC_IDFM_ASCENSEURS = "idfm_ascenseurs"
SRC_SNCF = "sncf"
SRC_SNCF_VOIES = "sncf_voies"
SRC_GARES_INFOS = "gares_infos"

MODES_IDFM = ["train", "rer", "metro", "tram", "bus", "autre"]
