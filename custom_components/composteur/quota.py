"""Compteur de requêtes de la clé SNCF sur 24 h glissantes, avec pause automatique."""

from __future__ import annotations

from datetime import datetime, timedelta
from email.utils import parsedate_to_datetime
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .api import ApiError
from .const import DOMAIN

STORAGE_VERSION = 1
SAVE_DELAY = 30  # secondes
PAUSE_DEFAUT = timedelta(minutes=15)
PAUSE_MAX = timedelta(hours=24)


class QuotaError(ApiError):
    """Requête non envoyée : le quota est épuisé ou l'API a demandé d'attendre."""


def fin_de_pause(retry_after: Any, now: datetime) -> datetime:
    """Instant où l'on peut reparler à l'API après un 429 (en-tête Retry-After : secondes ou date)."""
    delai = PAUSE_DEFAUT
    if isinstance(retry_after, str):
        if retry_after.strip().isdigit():
            delai = timedelta(seconds=int(retry_after))
        else:
            try:
                delai = parsedate_to_datetime(retry_after) - now
            except (TypeError, ValueError):
                pass
    return now + min(max(delai, timedelta(minutes=1)), PAUSE_MAX)


class ApiQuota:
    """Requêtes comptées par heure ; se souvient aussi d'une pause demandée par l'API."""

    def __init__(self, hass: HomeAssistant, entry_id: str, limite: int) -> None:
        self.limite = limite
        self._store: Store[dict[str, Any]] = Store(hass, STORAGE_VERSION, f"{DOMAIN}.quota.{entry_id}")
        self._heures: dict[int, int] = {}
        self._pause_jusqua: datetime | None = None

    @staticmethod
    def _heure() -> int:
        return int(dt_util.utcnow().timestamp() // 3600)

    @property
    def utilisees(self) -> int:
        """Requêtes des 24 dernières heures."""
        debut = self._heure() - 23
        return sum(n for h, n in self._heures.items() if h >= debut)

    @property
    def restantes(self) -> int:
        return max(0, self.limite - self.utilisees)

    @property
    def pause_jusqua(self) -> datetime | None:
        """Fin de la pause demandée par l'API, si elle dure encore."""
        if self._pause_jusqua and self._pause_jusqua > dt_util.utcnow():
            return self._pause_jusqua
        return None

    @property
    def en_pause(self) -> bool:
        return self.pause_jusqua is not None or self.restantes == 0

    def acquerir(self) -> None:
        """Compte une requête, ou la refuse (QuotaError)."""
        if self.en_pause:
            raise QuotaError("Quota API SNCF épuisé ou en pause : requête non envoyée")
        heure = self._heure()
        self._heures = {h: n for h, n in self._heures.items() if h >= heure - 23}
        self._heures[heure] = self._heures.get(heure, 0) + 1
        self._store.async_delay_save(self._donnees, SAVE_DELAY)

    def pause(self, retry_after: Any) -> None:
        """Arrête les requêtes après une réponse 429."""
        self._pause_jusqua = fin_de_pause(retry_after, dt_util.utcnow())
        self._store.async_delay_save(self._donnees, SAVE_DELAY)

    def _donnees(self) -> dict[str, Any]:
        fin = self.pause_jusqua
        return {"heures": {str(h): n for h, n in self._heures.items()}, "pause_jusqua": fin.isoformat() if fin else None}

    async def async_load(self) -> None:
        """Reprend le compteur sauvegardé avant un redémarrage."""
        data = await self._store.async_load()
        if not data:
            return
        self._heures = {int(h): n for h, n in (data.get("heures") or {}).items()}
        fin = data.get("pause_jusqua")
        self._pause_jusqua = dt_util.parse_datetime(fin) if fin else None

    async def async_save(self) -> None:
        await self._store.async_save(self._donnees())
