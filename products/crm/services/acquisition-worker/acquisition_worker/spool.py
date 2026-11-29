from __future__ import annotations

import json
import sqlite3
import time
from datetime import datetime, timezone
from dataclasses import dataclass
from pathlib import Path
from typing import Any


@dataclass(frozen=True)
class SpoolItem:
    id: int
    path: str
    payload: dict[str, Any]
    idempotency_key: str
    attempts: int
    run_id: str | None = None
    kind: str = "generic"


class DeliverySpool:
    def __init__(self, path: str) -> None:
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.connection = sqlite3.connect(path, check_same_thread=False)
        self.connection.execute("PRAGMA journal_mode=WAL")
        self.connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS deliveries (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              path TEXT NOT NULL,
              payload TEXT NOT NULL,
              idempotency_key TEXT NOT NULL UNIQUE,
              run_id TEXT,
              kind TEXT NOT NULL DEFAULT 'generic',
              state TEXT NOT NULL DEFAULT 'pending',
              attempts INTEGER NOT NULL DEFAULT 0,
              next_attempt_at REAL NOT NULL DEFAULT 0,
              last_error TEXT,
              created_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS run_manifests (
              run_id TEXT PRIMARY KEY,
              campaign_revision_id TEXT,
              lease_token TEXT NOT NULL,
              state TEXT NOT NULL,
              expected_batch_count INTEGER NOT NULL DEFAULT 0,
              acknowledged_batch_count INTEGER NOT NULL DEFAULT 0,
              completion_path TEXT,
              completion_payload TEXT,
              completion_key TEXT,
              created_at REAL NOT NULL,
              updated_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS quarantined_observations (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              run_id TEXT NOT NULL,
              batch_sequence INTEGER,
              observation_index INTEGER,
              external_id TEXT,
              error_code TEXT NOT NULL,
              payload TEXT NOT NULL,
              created_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS source_state (
              source_type TEXT PRIMARY KEY,
              cooldown_until REAL,
              health_status TEXT NOT NULL DEFAULT 'healthy',
              last_error TEXT,
              request_day TEXT,
              daily_request_count INTEGER NOT NULL DEFAULT 0,
              updated_at REAL NOT NULL
            );
            """
        )
        # Upgrade spools created by the V1 worker.
        columns = {row[1] for row in self.connection.execute("PRAGMA table_info(deliveries)")}
        for name, definition in (
            ("run_id", "TEXT"),
            ("kind", "TEXT NOT NULL DEFAULT 'generic'"),
            ("state", "TEXT NOT NULL DEFAULT 'pending'"),
        ):
            if name not in columns:
                self.connection.execute(f"ALTER TABLE deliveries ADD COLUMN {name} {definition}")
        self.connection.commit()

    def enqueue(self, path: str, payload: dict[str, Any], idempotency_key: str, *, run_id: str | None = None, kind: str = "generic") -> None:
        self.connection.execute(
            """INSERT OR IGNORE INTO deliveries
               (path, payload, idempotency_key, run_id, kind, created_at)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (path, json.dumps(payload, ensure_ascii=False), idempotency_key, run_id, kind, time.time()),
        )
        self.connection.commit()

    def due(self, limit: int = 20) -> list[SpoolItem]:
        rows = self.connection.execute(
            """SELECT id, path, payload, idempotency_key, attempts, run_id, kind
               FROM deliveries WHERE state IN ('pending', 'retry_wait')
                 AND next_attempt_at <= ?
               ORDER BY CASE kind WHEN 'batch' THEN 0 WHEN 'completion' THEN 1 ELSE 2 END, id LIMIT ?""",
            (time.time(), limit),
        ).fetchall()
        return [SpoolItem(int(r[0]), str(r[1]), json.loads(r[2]), str(r[3]), int(r[4]), r[5], str(r[6])) for r in rows]

    def acknowledge(self, item_id: int) -> None:
        row = self.connection.execute("SELECT run_id, kind FROM deliveries WHERE id = ?", (item_id,)).fetchone()
        if row and row[0] and row[1] == "batch":
            self.connection.execute(
                """UPDATE run_manifests SET acknowledged_batch_count = acknowledged_batch_count + 1,
                   state = 'delivery_pending', updated_at = ? WHERE run_id = ?""",
                (time.time(), row[0]),
            )
        elif row and row[0] and row[1] == "completion":
            self.connection.execute("UPDATE run_manifests SET state = 'terminal', updated_at = ? WHERE run_id = ?", (time.time(), row[0]))
        self.connection.execute("DELETE FROM deliveries WHERE id = ?", (item_id,))
        self.connection.commit()
        if row and row[0]:
            self.queue_completion_if_ready(str(row[0]))

    def fail(self, item: SpoolItem, error: str, *, retryable: bool = True, retry_after_seconds: int | None = None) -> None:
        attempts = item.attempts + 1
        if not retryable:
            self.connection.execute("UPDATE deliveries SET attempts = ?, state = 'blocked', last_error = ? WHERE id = ?", (attempts, error[:500], item.id))
            if item.run_id:
                self.connection.execute("UPDATE run_manifests SET state = 'blocked', updated_at = ? WHERE run_id = ?", (time.time(), item.run_id))
        else:
            delay = retry_after_seconds or min(3600, 60 * (2 ** min(attempts - 1, 6)))
            self.connection.execute("UPDATE deliveries SET attempts = ?, state = 'retry_wait', next_attempt_at = ?, last_error = ? WHERE id = ?", (attempts, time.time() + delay, error[:500], item.id))
        self.connection.commit()

    def start_run(self, run_id: str, lease_token: str, campaign_revision_id: str | None = None) -> None:
        now = time.time()
        self.connection.execute(
            """INSERT OR IGNORE INTO run_manifests
               (run_id, campaign_revision_id, lease_token, state, created_at, updated_at)
               VALUES (?, ?, ?, 'collecting', ?, ?)""",
            (run_id, campaign_revision_id, lease_token, now, now),
        )
        self.connection.commit()

    def set_completion(self, run_id: str, expected_batch_count: int, path: str, payload: dict[str, Any], key: str) -> None:
        self.connection.execute(
            """UPDATE run_manifests SET expected_batch_count = ?, completion_path = ?,
               completion_payload = ?, completion_key = ?, state = 'delivery_pending', updated_at = ?
               WHERE run_id = ?""",
            (expected_batch_count, path, json.dumps(payload, ensure_ascii=False), key, time.time(), run_id),
        )
        self.connection.commit()
        self.queue_completion_if_ready(run_id)

    def queue_completion_if_ready(self, run_id: str) -> None:
        row = self.connection.execute(
            """SELECT expected_batch_count, acknowledged_batch_count, completion_path,
               completion_payload, completion_key, state FROM run_manifests WHERE run_id = ?""",
            (run_id,),
        ).fetchone()
        if not row or row[5] in ("terminal", "blocked") or not row[2] or row[1] < row[0]:
            return
        self.enqueue(str(row[2]), json.loads(row[3]), str(row[4]), run_id=run_id, kind="completion")
        self.connection.execute("UPDATE run_manifests SET state = 'completion_pending', updated_at = ? WHERE run_id = ?", (time.time(), run_id))
        self.connection.commit()

    def quarantine(self, run_id: str, batch_sequence: int | None, index: int | None, payload: dict[str, Any], error_code: str) -> None:
        self.connection.execute(
            """INSERT INTO quarantined_observations
               (run_id, batch_sequence, observation_index, external_id, error_code, payload, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (run_id, batch_sequence, index, payload.get("externalId"), error_code, json.dumps(payload, ensure_ascii=False), time.time()),
        )
        self.connection.commit()

    def set_cooldown(self, source_type: str, seconds: int, error: str) -> None:
        now = time.time()
        self.connection.execute(
            """INSERT INTO source_state(source_type, cooldown_until, health_status, last_error, updated_at)
               VALUES (?, ?, 'cooldown', ?, ?)
               ON CONFLICT(source_type) DO UPDATE SET cooldown_until=excluded.cooldown_until,
                 health_status='cooldown', last_error=excluded.last_error, updated_at=excluded.updated_at""",
            (source_type, now + seconds, error[:500], now),
        )
        self.connection.commit()

    def cooldown_remaining(self, source_type: str) -> float:
        row = self.connection.execute("SELECT cooldown_until FROM source_state WHERE source_type = ?", (source_type,)).fetchone()
        return max(0.0, float(row[0]) - time.time()) if row and row[0] else 0.0

    def consume_request(self, source_type: str, daily_limit: int) -> bool:
        day = datetime.now(timezone.utc).date().isoformat()
        row = self.connection.execute(
            "SELECT request_day, daily_request_count FROM source_state WHERE source_type = ?",
            (source_type,),
        ).fetchone()
        count = int(row[1]) if row and row[0] == day else 0
        if count >= daily_limit:
            return False
        now = time.time()
        self.connection.execute(
            """INSERT INTO source_state(source_type, request_day, daily_request_count, updated_at)
               VALUES (?, ?, 1, ?)
               ON CONFLICT(source_type) DO UPDATE SET request_day=excluded.request_day,
                 daily_request_count=?, updated_at=excluded.updated_at""",
            (source_type, day, now, count + 1),
        )
        self.connection.commit()
        return True

    def count(self) -> int:
        return int(self.connection.execute("SELECT count(*) FROM deliveries WHERE state != 'blocked'").fetchone()[0])

    def is_pending(self, idempotency_key: str) -> bool:
        return self.connection.execute(
            "SELECT 1 FROM deliveries WHERE idempotency_key = ? AND state != 'blocked'",
            (idempotency_key,),
        ).fetchone() is not None

    def pending_batches(self, run_id: str) -> int:
        return int(self.connection.execute(
            "SELECT count(*) FROM deliveries WHERE run_id = ? AND kind = 'batch' AND state != 'blocked'",
            (run_id,),
        ).fetchone()[0])

    def oldest_age_seconds(self) -> int:
        row = self.connection.execute(
            "SELECT min(created_at) FROM deliveries WHERE state IN ('pending', 'retry_wait')"
        ).fetchone()
        return max(0, int(time.time() - float(row[0]))) if row and row[0] else 0

    def close(self) -> None:
        self.connection.close()
