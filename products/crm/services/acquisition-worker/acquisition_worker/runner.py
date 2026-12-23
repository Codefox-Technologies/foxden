from __future__ import annotations

import hashlib
import logging
import threading
import time
from typing import Any

from . import CONTRACT_VERSION
from .config import MODULE_OFF_POLL_SECONDS, Settings
from .crm_client import CRMClient, CRMError
from .linkedin_jobs import LinkedInJobsAdapter, SourceQueryError, SourceThrottled
from .models import Lease, Progress
from .spool import DeliverySpool

LOGGER = logging.getLogger("acquisition-worker")

# How long one campaign run may collect before it stops and reports partial.
RUN_DEADLINE_SECONDS = 40 * 60


class Worker:
    def __init__(self, settings: Settings, client: CRMClient, spool: DeliverySpool, adapter: LinkedInJobsAdapter) -> None:
        self.settings = settings
        self.client = client
        self.spool = spool
        self.adapter = adapter
        self.stop_event = threading.Event()

    def stop(self) -> None:
        self.stop_event.set()

    def flush_spool(self) -> None:
        for item in self.spool.due():
            try:
                _, response = self.client.post(item.path, item.payload, idempotency_key=item.idempotency_key)
                if item.kind == "batch" and response:
                    observations = item.payload.get("observations", [])
                    for error in response.get("errors", []):
                        index = int(error.get("index", -1))
                        if 0 <= index < len(observations):
                            self.spool.quarantine(item.run_id or "unknown", int(item.payload.get("sequence", 0)), index, observations[index], str(error.get("code", "invalid_observation")))
                self.spool.acknowledge(item.id)
            except CRMError as error:
                self.spool.fail(item, str(error), retryable=error.retryable, retry_after_seconds=error.retry_after_seconds)
                if not error.retryable:
                    LOGGER.error("Blocked spool delivery %s: %s", item.id, error)

    def _heartbeat_loop(self, lease: Lease, progress: Progress, stopped: threading.Event) -> None:
        sequence = 1
        while not stopped.wait(120):
            try:
                progress.spool_depth = self.spool.count()
                progress.oldest_spool_age_seconds = self.spool.oldest_age_seconds()
                self.client.heartbeat(lease, sequence, progress)
                sequence += 1
            except CRMError as error:
                LOGGER.warning("Background heartbeat failed for %s: %s", lease.run_id, error)
                if not error.retryable:
                    return

    def _stage_batch(self, lease: Lease, sequence: int, observations: list[dict[str, Any]]) -> str:
        payload = {"leaseToken": lease.lease_token, "contractVersion": CONTRACT_VERSION, "sequence": sequence, "observations": observations}
        digest = hashlib.sha256(self.client.encode(payload)).hexdigest()[:24]
        key = f"observations:{lease.run_id}:{sequence}:{digest}"
        self.spool.enqueue(f"/api/acquisition/runs/{lease.run_id}/observations", payload, key, run_id=lease.run_id, kind="batch")
        return key

    @staticmethod
    def _merge_provenance(existing: dict[str, Any], incoming: dict[str, Any]) -> None:
        old = existing.setdefault("metadata", {})
        new = incoming.get("metadata", {})
        terms = {value for value in str(old.get("searchTerms") or old.get("searchTerm") or "").split("|") if value}
        terms.update(value for value in str(new.get("searchTerms") or new.get("searchTerm") or "").split("|") if value)
        locations = {value for value in str(old.get("queryLocations") or old.get("queryLocation") or "").split("|") if value}
        locations.update(value for value in str(new.get("queryLocations") or new.get("queryLocation") or "").split("|") if value)
        old["searchTerms"] = "|".join(sorted(terms))[:500]
        old["queryLocations"] = "|".join(sorted(locations))[:500]

    def run_campaign(self, lease: Lease, max_seconds: float = RUN_DEADLINE_SECONDS) -> None:
        progress = Progress()
        self.spool.start_run(lease.run_id, lease.lease_token, getattr(lease, "campaign_revision_id", None))
        heartbeat_stop = threading.Event()
        heartbeat = threading.Thread(target=self._heartbeat_loop, args=(lease, progress, heartbeat_stop), daemon=True)
        heartbeat.start()
        observations_by_id: dict[str, dict[str, Any]] = {}
        source_errors: list[str] = []
        successful_queries = 0
        throttle_error: str | None = None
        deadline = time.monotonic() + max_seconds
        try:
            try:
                progress.spool_depth = self.spool.count()
                progress.oldest_spool_age_seconds = self.spool.oldest_age_seconds()
                self.client.heartbeat(lease, 0, progress)
            except CRMError as error:
                LOGGER.warning("Initial heartbeat failed for %s; continuing with durable collection: %s", lease.run_id, error)
                if not error.retryable:
                    return
            queries = [(location, term) for location in lease.campaign.locations for term in lease.campaign.search_terms][:40]
            per_run_limit = getattr(self.settings, "per_run_request_limit", 40)
            daily_limit = getattr(self.settings, "daily_request_limit", 400)
            queries = queries[:per_run_limit]
            progress.estimated_request_count = len(queries)
            for location, search_term in queries:
                if self.stop_event.is_set() or time.monotonic() >= deadline:
                    source_errors.append("run stopped before all queries completed")
                    break
                cooldown = self.spool.cooldown_remaining("linkedin_jobs")
                if cooldown > 0:
                    throttle_error = f"LinkedIn global cooldown active for {int(cooldown)} seconds"
                    break
                if not self.spool.consume_request("linkedin_jobs", daily_limit):
                    throttle_error = "LinkedIn daily request budget exhausted"
                    self.spool.set_cooldown("linkedin_jobs", 60 * 60, throttle_error)
                    break
                progress.query_count += 1
                progress.actual_request_count += 1
                try:
                    rows = self.adapter.query(lease.campaign, search_term, location, deadline_monotonic=deadline)
                    successful_queries += 1
                    progress.fetched_count += len(rows)
                    for row in rows:
                        external_id = row.get("externalId")
                        if not external_id:
                            self.spool.quarantine(lease.run_id, None, None, row, "missing_external_id")
                            continue
                        if external_id in observations_by_id:
                            self._merge_provenance(observations_by_id[external_id], row)
                        else:
                            observations_by_id[external_id] = row
                except SourceThrottled as error:
                    for row in error.observations:
                        external_id = row.get("externalId")
                        if external_id in observations_by_id:
                            self._merge_provenance(observations_by_id[external_id], row)
                        elif external_id:
                            observations_by_id[external_id] = row
                    throttle_error = str(error)[:1000]
                    self.spool.set_cooldown("linkedin_jobs", 6 * 60 * 60, throttle_error)
                    break
                except SourceQueryError as error:
                    progress.failed_count += 1
                    source_errors.append(str(error)[:200])
                if not self.stop_event.is_set():
                    self.adapter.wait_between_queries()

            all_observations = list(observations_by_id.values())
            batch_count = 0
            for start in range(0, len(all_observations), 100):
                batch = all_observations[start:start + 100]
                self._stage_batch(lease, batch_count, batch)
                batch_count += 1
            self.flush_spool()

            if self.spool.pending_batches(lease.run_id) == 0:
                progress.delivered_count = len(all_observations)

            status = "throttled" if throttle_error else "failed" if queries and successful_queries == 0 else "partial" if source_errors else "succeeded"
            completion_payload = {
                "leaseToken": lease.lease_token,
                "status": status,
                "progress": progress.to_json(),
                "errorCode": "linkedin_429" if throttle_error else "source_failure" if source_errors else None,
                "errorSummary": throttle_error or "; ".join(source_errors)[:1000] or None,
                "retryAfterSeconds": 6 * 60 * 60 if throttle_error else None,
                "expectedBatchCount": batch_count,
            }
            completion_key = f"complete:{lease.run_id}:{status}"
            self.spool.set_completion(lease.run_id, batch_count, f"/api/acquisition/runs/{lease.run_id}/complete", completion_payload, completion_key)
            self.flush_spool()
        except CRMError as error:
            LOGGER.error("CRM interrupted run %s; durable state retained: %s", lease.run_id, error)
        finally:
            heartbeat_stop.set()
            heartbeat.join(timeout=2)

    def run_forever(self) -> None:
        LOGGER.info("Worker %s started", self.settings.worker_id)
        module_off = False
        while not self.stop_event.is_set():
            try:
                self.flush_spool()
                lease = self.client.lease(self.settings.worker_id)
                if module_off:
                    LOGGER.info("Acquisition module is on again; polling every %ss", self.settings.poll_seconds)
                    module_off = False
                if lease is None:
                    self.stop_event.wait(self.settings.poll_seconds)
                    continue
                self.run_campaign(lease)
            except CRMError as error:
                # The lease route never answers 404 itself: that is the CRM's
                # proxy refusing a switched-off module. Said once, not an
                # ERROR a minute for as long as the module stays off.
                if error.status == 404:
                    if not module_off:
                        LOGGER.info("Acquisition module is switched off on this instance (DISABLED_MODULES); checking again hourly")
                        module_off = True
                    self.stop_event.wait(MODULE_OFF_POLL_SECONDS)
                    continue
                LOGGER.error("CRM poll failed: %s", error)
                self.stop_event.wait(self.settings.poll_seconds)
            except Exception:
                LOGGER.exception("Unexpected worker loop failure")
                self.stop_event.wait(self.settings.poll_seconds)
        self.flush_spool()
        self.spool.close()
