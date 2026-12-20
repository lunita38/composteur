"""Réponses d'API simulées, au format des vraies (relevées le 20/12/2026)."""

from datetime import datetime, timedelta


def iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%S.000Z")


def nav(dt: datetime) -> str:
    return dt.strftime("%Y%m%dT%H%M%S")


def stop_monitoring(now_utc: datetime) -> dict:
    def visit(line, num, dest, minutes, plat="unknown", aimed_delta=0):
        t = now_utc + timedelta(minutes=minutes)
        return {
            "MonitoredVehicleJourney": {
                "LineRef": {"value": f"STIF:Line::{line}:"},
                "OperatorRef": {"value": "SNCF_ACCES_CLOUD:Operator::SNCF:"},
                "TrainNumbers": {"TrainNumberRef": [{"value": num}]},
                "JourneyNote": [{"value": "DIPI"}],
                "DestinationName": [{"value": dest}],
                "MonitoredCall": {
                    "ExpectedDepartureTime": iso(t),
                    "AimedDepartureTime": iso(t - timedelta(minutes=aimed_delta)),
                    "DeparturePlatformName": {"value": plat},
                    "DepartureStatus": "onTime",
                },
            }
        }

    return {
        "Siri": {
            "ServiceDelivery": {
                "StopMonitoringDelivery": [
                    {
                        "MonitoredStopVisit": [
                            visit("C01736", "164887", "Dreux", 20, "12"),
                            visit("C01742", "", "Saint-Germain-en-Laye", 5),
                            visit("C01384", "", "Olympiades", 2),
                            {"MonitoredVehicleJourney": {"MonitoredCall": {"DepartureBoardingActivity": "noBoarding", "ExpectedDepartureTime": iso(now_utc)}}},
                        ]
                    }
                ]
            }
        }
    }


def disruptions_bulk(now_paris: datetime) -> dict:
    past = nav(now_paris - timedelta(days=2))
    soon = nav(now_paris + timedelta(days=3))
    later = nav(now_paris + timedelta(days=10))
    return {
        "disruptions": [
            {"id": "d1", "applicationPeriods": [{"begin": past, "end": soon}], "lastUpdate": past, "cause": "WORKS",
             "severity": "DISTURBED", "tags": ["Travaux"], "title": "Métro 14 : travaux",
             "message": "<p>Trafic réduit<br>entre Olympiades et Châtelet</p>"},
            {"id": "d2", "applicationPeriods": [{"begin": soon, "end": later}], "lastUpdate": past, "cause": "WORKS",
             "severity": "INFORMATION", "tags": [], "title": "Fermeture prévue", "message": "Fermeture le week-end"},
            {"id": "d3", "applicationPeriods": [{"begin": past, "end": later}], "lastUpdate": past, "cause": "DISTURBANCE",
             "severity": "INFORMATION", "tags": ["Ascenseur"], "title": "Ascenseur", "message": "Ascenseur hors service"},
            {"id": "d4", "applicationPeriods": [{"begin": nav(now_paris - timedelta(days=9)), "end": past}], "cause": "WORKS",
             "severity": "BLOCKING", "tags": [], "title": "Ancien", "message": "fini"},
        ],
        "lines": [
            {"id": "line:IDFM:C01384", "name": "14", "shortName": "14", "mode": "Metro",
             "impactedObjects": [
                 {"type": "line", "id": "line:IDFM:C01384", "name": "14", "disruptionIds": ["d1", "d2", "d4"]},
                 {"type": "stop_area", "id": "x", "name": "Olympiades", "disruptionIds": ["d3"]},
             ]},
        ],
    }


def sncf_section(dep: datetime, arr: datetime, num: str, uic: str, delay: int = 0) -> dict:
    return {
        "type": "public_transport",
        "departure_date_time": nav(dep + timedelta(minutes=delay)),
        "base_departure_date_time": nav(dep),
        "arrival_date_time": nav(arr + timedelta(minutes=delay)),
        "base_arrival_date_time": nav(arr),
        "display_informations": {"headsign": num, "trip_short_name": num, "commercial_mode": "Train Transilien", "direction": "Paris Montparnasse"},
        "from": {"stop_point": {"codes": [{"type": "UIC", "value": uic}]}},
    }


def sncf_journeys(now_paris: datetime) -> dict:
    d1 = now_paris + timedelta(minutes=30)
    d2 = now_paris + timedelta(minutes=90)
    return {
        "journeys": [
            {"duration": 3480, "status": "", "sections": [sncf_section(d1, d1 + timedelta(minutes=58), "165802", "87393488", delay=7)],
             "links": [{"type": "disruption", "id": "x1"}]},
            {"duration": 3480, "status": "", "sections": [sncf_section(d2, d2 + timedelta(minutes=58), "165804", "87393488")]},
        ],
        "disruptions": [{"id": "x1", "severity": {"effect": "SIGNIFICANT_DELAYS"}, "messages": [{"text": "Retard dû à un incident"}]}],
    }


def sncf_departures(now_paris: datetime) -> dict:
    t = now_paris + timedelta(minutes=12)
    return {
        "departures": [
            {"display_informations": {"code": "421I", "commercial_mode": "Train", "direction": "La Rochelle (LA ROCHELLE)",
                                      "headsign": "La Rochelle", "trip_short_name": "8572"},
             "stop_date_time": {"departure_date_time": nav(t), "base_departure_date_time": nav(t), "data_freshness": "realtime"},
             "stop_point": {"codes": [{"type": "UIC", "value": "87391003"}]}},
        ]
    }


def line_reports(now_paris):
    """Messages Navitia d'une ligne : une panne d'ascenseur et une perturbation ordinaire."""
    debut = (now_paris - timedelta(days=3)).strftime("%Y%m%dT%H%M%S")
    fin = (now_paris + timedelta(days=300)).strftime("%Y%m%dT%H%M%S")
    return {
        "disruptions": [
            {
                "tags": ["Ascenseur"],
                "reference": "GARES_CONNEXIONS_elevator_1231_x",
                "application_periods": [{"begin": debut, "end": fin}],
                "messages": [{"text": "PONT CARDINET Panne de l'ascenseur situé Quai E", "channel": {"types": ["web"]}}],
                "impacted_objects": [{"pt_object": {"id": "stop_area:IDFM:71475", "name": "Pont Cardinet (Paris)"}}],
            },
            {"tags": [], "application_periods": [{"begin": debut, "end": fin}], "messages": []},
        ]
    }
