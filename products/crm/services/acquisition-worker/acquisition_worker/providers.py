from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Protocol

from .models import Campaign


@dataclass(frozen=True)
class RequestBudget:
    logical_requests: int
    estimated_http_requests: int
    ceiling: int


@dataclass(frozen=True)
class SourceHealth:
    status: str
    cooldown_until: str | None = None
    detail: str | None = None


class AcquisitionSourceAdapter(Protocol):
    source_type: str
    contract_version: int

    def estimate(self, campaign: Campaign) -> RequestBudget: ...
    def query(self, campaign: Campaign, search_term: str, location: str, **kwargs: Any) -> list[dict[str, Any]]: ...
    def wait_between_queries(self) -> None: ...
    def health(self) -> SourceHealth: ...
