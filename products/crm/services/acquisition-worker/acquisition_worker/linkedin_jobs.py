from __future__ import annotations

import hashlib
import html
import logging
import random
import re
import time
import math
from urllib.parse import urlparse, urlunparse
from datetime import date, datetime, timezone
from typing import Any, Callable

from .models import Campaign
from .providers import RequestBudget, SourceHealth


class SourceThrottled(Exception):
    def __init__(self, message: str, observations: list[dict[str, Any]] | None = None):
        super().__init__(message)
        self.observations = observations or []


class SourceQueryError(Exception):
    pass


class _ThrottleLogHandler(logging.Handler):
    def __init__(self) -> None:
        super().__init__(level=logging.ERROR)
        self.detected = False

    def emit(self, record: logging.LogRecord) -> None:
        message = record.getMessage().lower()
        if "429 response" in message or "too many requests" in message:
            self.detected = True


def is_missing(value: Any) -> bool:
    if value is None:
        return True
    if isinstance(value, float) and math.isnan(value):
        return True
    try:
        return bool(value != value)
    except (TypeError, ValueError):
        return False


def _is_linkedin_host(hostname: str | None) -> bool:
    host = (hostname or "").lower()
    return host == "linkedin.com" or host.endswith(".linkedin.com")


def canonicalize_job_url(url: str) -> str | None:
    try:
        parsed = urlparse(url)
        if not _is_linkedin_host(parsed.hostname):
            return None
        match = re.search(r"/jobs/view/(?:[^/]*-)?(\d+)", parsed.path, re.I)
        if not match:
            return None
        return f"https://www.linkedin.com/jobs/view/{match.group(1)}"
    except ValueError:
        return None


def canonicalize_company_url(url: str) -> str | None:
    try:
        parsed = urlparse(url)
        if not _is_linkedin_host(parsed.hostname):
            return None
        match = re.match(r"^/company/([^/]+)/?", parsed.path, re.I)
        if not match:
            return None
        return urlunparse(("https", "www.linkedin.com", f"/company/{match.group(1).lower()}", "", "", ""))
    except ValueError:
        return None


def extract_job_id(url: str) -> str:
    canonical = canonicalize_job_url(url)
    if canonical:
        return canonical.rsplit("/", 1)[-1]
    for pattern in (
        r"linkedin\.com/jobs/view/(\d+)",
        r"currentJobId=(\d+)",
        r"jobId=(\d+)",
    ):
        match = re.search(pattern, url)
        if match:
            return match.group(1)
    return hashlib.sha256((canonical or url).encode("utf-8")).hexdigest()[:24]


def plain_text(value: Any, limit: int) -> str:
    if is_missing(value):
        return ""
    text = html.unescape(re.sub(r"<[^>]+>", " ", str(value)))
    normalized = re.sub(r"\s+", " ", text).strip()
    encoded = normalized.encode("utf-16-le")
    if len(encoded) <= limit * 2:
        return normalized
    return encoded[: limit * 2].decode("utf-16-le", errors="ignore")


def iso_datetime(value: Any) -> str | None:
    if is_missing(value) or value == "":
        return None
    if isinstance(value, datetime):
        current = value if value.tzinfo else value.replace(tzinfo=timezone.utc)
        return current.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    if isinstance(value, date):
        return datetime(
            value.year, value.month, value.day, tzinfo=timezone.utc
        ).isoformat().replace("+00:00", "Z")
    try:
        current = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        if current.tzinfo is None:
            current = current.replace(tzinfo=timezone.utc)
        return current.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    except ValueError:
        return None


def row_to_observation(
    row: Any, *, search_term: str, location: str, observed_at: str
) -> dict[str, Any] | None:
    get: Callable[[str], Any] = row.get
    job_url = canonicalize_job_url(plain_text(get("job_url") or get("url"), 2000))
    title = plain_text(get("title"), 500)
    company = plain_text(get("company"), 300)
    found_location = plain_text(get("location"), 300) or location
    if not job_url or not title or not company:
        return None
    company_url = canonicalize_company_url(plain_text(
        get("company_url") or get("company_url_direct"), 2000
    ))
    source_company_id = None
    if company_url:
        company_path = company_url.rsplit("/", 1)[-1]
        if company_path.isdigit():
            source_company_id = company_path
    return {
        "externalId": extract_job_id(job_url),
        "jobUrl": job_url,
        "jobTitle": title,
        "companyName": company,
        "companyUrl": company_url or None,
        "sourceCompanyId": source_company_id,
        "location": found_location,
        "publishedAt": iso_datetime(get("date_posted")),
        "isRemote": bool(get("is_remote")) if not is_missing(get("is_remote")) else None,
        "jobType": plain_text(get("job_type"), 120) or None,
        "descriptionExcerpt": plain_text(get("description"), 2000) or None,
        "observedAt": observed_at,
        "metadata": {
            "searchTerm": search_term,
            "queryLocation": location,
            "rawPayloadHash": hashlib.sha256(str(dict(row)).encode("utf-8")).hexdigest(),
            "language": "en",
        },
    }


class LinkedInJobsAdapter:
    source_type = "linkedin_jobs"
    contract_version = 1
    def __init__(
        self,
        *,
        jitter_min_seconds: float,
        jitter_max_seconds: float,
        scrape: Callable[..., Any] | None = None,
    ) -> None:
        # jobspy pulls in pandas, so it loads on the first query, not here: a
        # one-shot poll that finds no work never pays for it.
        self._scrape = scrape
        self.jitter_min_seconds = jitter_min_seconds
        self.jitter_max_seconds = jitter_max_seconds

    @property
    def scrape(self) -> Callable[..., Any]:
        if self._scrape is None:
            from jobspy import scrape_jobs

            self._scrape = scrape_jobs
        return self._scrape

    def estimate(self, campaign: Campaign) -> RequestBudget:
        logical = min(40, len(campaign.search_terms) * len(campaign.locations))
        return RequestBudget(logical, logical, logical)

    def health(self) -> SourceHealth:
        return SourceHealth("healthy")

    def query(
        self,
        campaign: Campaign,
        search_term: str,
        location: str,
        *,
        deadline_monotonic: float | None = None,
    ) -> list[dict[str, Any]]:
        delays = (2, 10, 30)
        last_error: Exception | None = None
        for attempt, delay in enumerate(delays, start=1):
            if deadline_monotonic is not None and time.monotonic() + 90 >= deadline_monotonic:
                raise SourceQueryError("run deadline does not allow another source query")
            throttle_handler = _ThrottleLogHandler()
            linkedin_logger = logging.getLogger("JobSpy:LinkedIn")
            linkedin_logger.addHandler(throttle_handler)
            try:
                frame = self.scrape(
                    site_name=["linkedin"],
                    search_term=search_term,
                    location=location,
                    results_wanted=campaign.per_query_limit,
                    hours_old=campaign.recency_hours,
                    linkedin_fetch_description=False,
                    request_timeout=30,
                )
                observed_at = datetime.now(timezone.utc).isoformat().replace(
                    "+00:00", "Z"
                )
                observations: list[dict[str, Any]] = []
                if frame is not None:
                    for _, row in frame.iterrows():
                        observation = row_to_observation(
                            row,
                            search_term=search_term,
                            location=location,
                            observed_at=observed_at,
                        )
                        if observation:
                            observations.append(observation)
                if throttle_handler.detected:
                    raise SourceThrottled(
                        "LinkedIn returned 429 through JobSpy",
                        observations,
                    )
                return observations
            except Exception as error:  # third-party library errors are not stable types
                if isinstance(error, SourceThrottled):
                    raise
                last_error = error
                message = str(error).lower()
                if "429" in message or "too many" in message or "rate limit" in message:
                    raise SourceThrottled(str(error)) from error
                if attempt == len(delays):
                    break
                time.sleep(delay + random.uniform(0, 1))
            finally:
                linkedin_logger.removeHandler(throttle_handler)
        raise SourceQueryError(str(last_error or "LinkedIn query failed"))

    def wait_between_queries(self) -> None:
        time.sleep(
            random.uniform(
                self.jitter_min_seconds, self.jitter_max_seconds
            )
        )
