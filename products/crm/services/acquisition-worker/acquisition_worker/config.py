from __future__ import annotations

import os
import socket
from dataclasses import dataclass

# Fixed at what production runs. The worker only ever runs beside the app in
# the same compose project, so its origin and spool volume are the compose
# file's, and the pacing values are the ones the LinkedIn adapter was tuned to.
# The secret is the one thing an operator supplies. CRM_ORIGIN and
# ACQUISITION_SPOOL_PATH may override the two paths (the tests do).
CRM_ORIGIN = "http://app:3000"
SPOOL_PATH = "/var/lib/acquisition-worker/spool.db"
POLL_SECONDS = 60
# How long to wait between leases while the CRM answers 404, which is its proxy
# refusing a switched-off module (DISABLED_MODULES=acquisition). The deploy
# compose runs this service either way, so it idles rather than erroring every
# minute, and notices the module coming back within the hour.
MODULE_OFF_POLL_SECONDS = 60 * 60
HTTP_TIMEOUT_SECONDS = 30
QUERY_JITTER_MIN_SECONDS = 1.5
QUERY_JITTER_MAX_SECONDS = 3.0
PER_RUN_REQUEST_LIMIT = 40
DAILY_REQUEST_LIMIT = 400


@dataclass(frozen=True)
class Settings:
    crm_origin: str
    secret: str
    worker_id: str
    poll_seconds: int
    http_timeout_seconds: int
    spool_path: str
    query_jitter_min_seconds: float
    query_jitter_max_seconds: float
    per_run_request_limit: int
    daily_request_limit: int

    @classmethod
    def from_env(cls) -> "Settings":
        secret = os.getenv("ACQUISITION_WORKER_SECRET", "")
        if len(secret) < 32:
            raise ValueError("ACQUISITION_WORKER_SECRET must be at least 32 characters")
        return cls(
            crm_origin=os.getenv("CRM_ORIGIN") or CRM_ORIGIN,
            secret=secret,
            worker_id=f"{socket.gethostname()}:{os.getpid()}",
            poll_seconds=POLL_SECONDS,
            http_timeout_seconds=HTTP_TIMEOUT_SECONDS,
            spool_path=os.getenv("ACQUISITION_SPOOL_PATH") or SPOOL_PATH,
            query_jitter_min_seconds=QUERY_JITTER_MIN_SECONDS,
            query_jitter_max_seconds=QUERY_JITTER_MAX_SECONDS,
            per_run_request_limit=PER_RUN_REQUEST_LIMIT,
            daily_request_limit=DAILY_REQUEST_LIMIT,
        )
