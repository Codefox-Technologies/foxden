from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class Campaign:
    campaign_id: str
    name: str
    source_type: str
    search_terms: list[str]
    locations: list[str]
    required_signals: list[str]
    excluded_terms: list[str]
    pain_categories: list[str]
    recency_hours: int
    per_query_limit: int
    dry_run: bool

    @classmethod
    def from_json(cls, value: dict[str, Any]) -> "Campaign":
        return cls(
            campaign_id=str(value["campaignId"]),
            name=str(value["name"]),
            source_type=str(value["sourceType"]),
            search_terms=[str(item) for item in value.get("searchTerms", [])],
            locations=[str(item) for item in value.get("locations", [])],
            required_signals=[str(item) for item in value.get("requiredSignals", [])],
            excluded_terms=[str(item) for item in value.get("excludedTerms", [])],
            pain_categories=[str(item) for item in value.get("painCategories", [])],
            recency_hours=int(value.get("recencyHours", 168)),
            per_query_limit=int(value.get("perQueryLimit", 25)),
            dry_run=bool(value.get("dryRun", True)),
        )


@dataclass(frozen=True)
class Lease:
    run_id: str
    lease_token: str
    lease_expires_at: str
    campaign: Campaign
    campaign_revision_id: str | None = None

    @classmethod
    def from_json(cls, value: dict[str, Any]) -> "Lease":
        return cls(
            run_id=str(value["runId"]),
            lease_token=str(value["leaseToken"]),
            lease_expires_at=str(value["leaseExpiresAt"]),
            campaign=Campaign.from_json(value["campaign"]),
            campaign_revision_id=(str(value["campaignRevisionId"]) if value.get("campaignRevisionId") else None),
        )


@dataclass
class Progress:
    query_count: int = 0
    fetched_count: int = 0
    delivered_count: int = 0
    failed_count: int = 0
    estimated_request_count: int = 0
    actual_request_count: int = 0
    spool_depth: int = 0
    oldest_spool_age_seconds: int = 0

    def to_json(self) -> dict[str, int]:
        return {
            "queryCount": self.query_count,
            "fetchedCount": self.fetched_count,
            "deliveredCount": self.delivered_count,
            "failedCount": self.failed_count,
            "estimatedRequestCount": self.estimated_request_count,
            "actualRequestCount": self.actual_request_count,
            "spoolDepth": self.spool_depth,
            "oldestSpoolAgeSeconds": self.oldest_spool_age_seconds,
        }
