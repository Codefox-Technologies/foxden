from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass
from typing import Any

from . import CONTRACT_VERSION, WORKER_VERSION
from .models import Lease, Progress
from .signing import signature


@dataclass
class CRMError(Exception):
    status: int
    code: str
    retryable: bool
    retry_after_seconds: int | None = None

    def __str__(self) -> str:
        return f"CRM {self.status}: {self.code}"


class CRMClient:
    def __init__(self, origin: str, secret: str, timeout_seconds: int) -> None:
        self.origin = origin.rstrip("/")
        self.secret = secret
        self.timeout_seconds = timeout_seconds

    @staticmethod
    def encode(payload: dict[str, Any]) -> bytes:
        return json.dumps(
            payload, ensure_ascii=False, separators=(",", ":"), sort_keys=True
        ).encode("utf-8")

    def post(
        self,
        path: str,
        payload: dict[str, Any],
        *,
        idempotency_key: str | None = None,
    ) -> tuple[int, dict[str, Any] | None]:
        body = self.encode(payload)
        timestamp = str(int(time.time()))
        headers = {
            "Content-Type": "application/json",
            "X-Codefox-Timestamp": timestamp,
            "X-Codefox-Acquisition-Signature": signature(
                self.secret, timestamp, body
            ),
        }
        if idempotency_key:
            headers["X-Idempotency-Key"] = idempotency_key
        request = urllib.request.Request(
            f"{self.origin}{path}", data=body, headers=headers, method="POST"
        )
        try:
            with urllib.request.urlopen(
                request, timeout=self.timeout_seconds
            ) as response:
                raw = response.read()
                try:
                    return response.status, json.loads(raw) if raw else None
                except json.JSONDecodeError as error:
                    raise CRMError(0, "invalid_success_json", True) from error
        except urllib.error.HTTPError as error:
            raw = error.read()
            try:
                parsed = json.loads(raw) if raw else {}
            except json.JSONDecodeError:
                parsed = {}
            code = str(parsed.get("error", f"http_{error.code}"))
            raise CRMError(
                status=error.code,
                code=code,
                retryable=error.code == 429 or error.code >= 500,
                retry_after_seconds=(int(error.headers.get("Retry-After")) if error.headers.get("Retry-After", "").isdigit() else None),
            ) from error
        except (urllib.error.URLError, TimeoutError) as error:
            raise CRMError(status=0, code=error.__class__.__name__, retryable=True) from error

    def lease(self, worker_id: str) -> Lease | None:
        payload = {
            "workerId": worker_id,
            "workerVersion": WORKER_VERSION,
            "contractVersions": [CONTRACT_VERSION],
            "sourceTypes": ["linkedin_jobs"],
        }
        request_key = f"lease:{worker_id}:{uuid.uuid4()}"
        try:
            status, body = self.post(
                "/api/acquisition/runs/lease",
                payload,
                idempotency_key=request_key,
            )
        except CRMError as error:
            if not error.retryable:
                raise
            time.sleep(2)
            status, body = self.post(
                "/api/acquisition/runs/lease",
                payload,
                idempotency_key=request_key,
            )
        if status == 204 or body is None:
            return None
        return Lease.from_json(body)

    def heartbeat(
        self, lease: Lease, sequence: int, progress: Progress
    ) -> dict[str, Any] | None:
        _, body = self.post(
            f"/api/acquisition/runs/{lease.run_id}/heartbeat",
            {
                "leaseToken": lease.lease_token,
                "sequence": sequence,
                "progress": progress.to_json(),
            },
        )
        return body

    def observations(
        self,
        lease: Lease,
        sequence: int,
        observations: list[dict[str, Any]],
        idempotency_key: str,
    ) -> dict[str, Any] | None:
        _, body = self.post(
            f"/api/acquisition/runs/{lease.run_id}/observations",
            {
                "leaseToken": lease.lease_token,
                "contractVersion": CONTRACT_VERSION,
                "sequence": sequence,
                "observations": observations,
            },
            idempotency_key=idempotency_key,
        )
        return body

    def complete(
        self,
        lease: Lease,
        status: str,
        progress: Progress,
        *,
        error_code: str | None = None,
        error_summary: str | None = None,
        retry_after_seconds: int | None = None,
        expected_batch_count: int | None = None,
    ) -> None:
        self.post(
            f"/api/acquisition/runs/{lease.run_id}/complete",
            {
                "leaseToken": lease.lease_token,
                "status": status,
                "progress": progress.to_json(),
                "errorCode": error_code,
                "errorSummary": error_summary,
                "retryAfterSeconds": retry_after_seconds,
                "expectedBatchCount": expected_batch_count,
            },
            idempotency_key=f"complete:{lease.run_id}:{status}",
        )
