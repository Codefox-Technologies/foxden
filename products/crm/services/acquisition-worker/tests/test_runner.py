import json
import logging
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from acquisition_worker.crm_client import CRMError
from acquisition_worker.linkedin_jobs import SourceQueryError, SourceThrottled
from acquisition_worker.models import Campaign, Lease
from acquisition_worker.runner import Worker
from acquisition_worker.spool import DeliverySpool


def lease() -> Lease:
    return Lease(
        run_id="run-1",
        lease_token="token-0123456789abcdef0123456789",
        lease_expires_at="2026-07-21T12:10:00Z",
        campaign=Campaign(
            campaign_id="campaign-1",
            name="Campaign",
            source_type="linkedin_jobs",
            search_terms=["support", "operations"],
            locations=["United Arab Emirates"],
            required_signals=[],
            excluded_terms=[],
            pain_categories=[],
            recency_hours=168,
            per_query_limit=25,
            dry_run=False,
        ),
    )


class FakeClient:
    def __init__(self, fail_delivery: bool = False, invalid_response: bool = False) -> None:
        self.fail_delivery = fail_delivery
        self.posts = []
        self.completions = []
        self.invalid_response = invalid_response

    @staticmethod
    def encode(payload):
        return json.dumps(payload, sort_keys=True).encode()

    def heartbeat(self, *_args):
        return None

    def post(self, path, payload, *, idempotency_key=None):
        if self.fail_delivery and path.endswith("/observations"):
            raise CRMError(503, "unavailable", True)
        self.posts.append((path, payload, idempotency_key))
        if self.invalid_response and path.endswith("/observations"):
            return 200, {"invalid": 1, "errors": [{"index": 0, "code": "bad_row"}]}
        return 200, {}

    def complete(self, lease_value, status, progress, **kwargs):
        self.completions.append((lease_value, status, progress, kwargs))


class ScriptedLeaseClient(FakeClient):
    """Answers each lease from a script: an error to raise, or a lease (or None) to return."""

    def __init__(self, answers) -> None:
        super().__init__()
        self.answers = list(answers)

    def lease(self, _worker_id):
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer


class StopAfterWaits:
    """A stop event that records every wait and ends the loop after `limit` of them."""

    def __init__(self, limit: int) -> None:
        self.limit = limit
        self.waits: list[float] = []

    def is_set(self) -> bool:
        return len(self.waits) >= self.limit

    def wait(self, seconds: float) -> bool:
        self.waits.append(seconds)
        return self.is_set()


class ThrottlingAdapter:
    def __init__(self) -> None:
        self.calls = 0

    def query(self, _campaign, _term, _location, **_kwargs):
        self.calls += 1
        if self.calls == 2:
            raise SourceThrottled("429")
        return [
            {
                "externalId": "job-1",
                "jobUrl": "https://www.linkedin.com/jobs/view/1",
                "jobTitle": "Support",
                "companyName": "Acme",
                "location": "United Arab Emirates",
                "observedAt": "2026-07-21T12:00:00Z",
            }
        ]

    def wait_between_queries(self):
        return None


class RecordingAdapter:
    def __init__(self) -> None:
        self.calls = []

    def query(self, _campaign, term, location, **_kwargs):
        self.calls.append((location, term))
        return []

    def wait_between_queries(self):
        return None


class FailingAdapter(RecordingAdapter):
    def query(self, _campaign, term, location, **_kwargs):
        self.calls.append((location, term))
        raise SourceQueryError("provider down")


class RunnerTest(unittest.TestCase):
    def worker(self, directory: str, client: FakeClient, adapter) -> Worker:
        settings = SimpleNamespace(worker_id="worker-1", poll_seconds=60)
        return Worker(
            settings=settings,
            client=client,
            spool=DeliverySpool(str(Path(directory) / "spool.db")),
            adapter=adapter,
        )

    def test_delivers_partial_evidence_before_completing_throttled(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            client = FakeClient()
            worker = self.worker(directory, client, ThrottlingAdapter())
            worker.run_campaign(lease())
            self.assertEqual(len(client.posts), 2)
            self.assertTrue(client.posts[0][0].endswith("/observations"))
            self.assertTrue(client.posts[1][0].endswith("/complete"))
            self.assertEqual(client.posts[1][1]["status"], "throttled")

    def test_does_not_complete_when_delivery_is_spooled(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            client = FakeClient(fail_delivery=True)
            worker = self.worker(directory, client, ThrottlingAdapter())
            current = lease()
            current = Lease(
                run_id=current.run_id,
                lease_token=current.lease_token,
                lease_expires_at=current.lease_expires_at,
                campaign=Campaign(
                    **{**current.campaign.__dict__, "search_terms": ["support"]}
                ),
            )
            worker.run_campaign(current)
            self.assertEqual(client.completions, [])
            self.assertEqual(worker.spool.count(), 1)

            client.fail_delivery = False
            worker.spool.connection.execute("UPDATE deliveries SET next_attempt_at = 0")
            worker.spool.connection.commit()
            worker.flush_spool()
            worker.flush_spool()
            self.assertEqual(worker.spool.count(), 0)
            completion = next(post for post in client.posts if post[0].endswith("/complete"))
            self.assertEqual(completion[1]["expectedBatchCount"], 1)

    def test_all_query_failures_complete_failed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            client = FakeClient()
            worker = self.worker(directory, client, FailingAdapter())
            worker.run_campaign(lease())
            completion = next(post for post in client.posts if post[0].endswith("/complete"))
            self.assertEqual(completion[1]["status"], "failed")

    def test_quarantines_invalid_rows_from_successful_response(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            client = FakeClient(invalid_response=True)
            worker = self.worker(directory, client, ThrottlingAdapter())
            worker.run_campaign(lease())
            count = worker.spool.connection.execute("SELECT count(*) FROM quarantined_observations").fetchone()[0]
            self.assertEqual(count, 1)

    def test_global_cooldown_prevents_source_call(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            client = FakeClient()
            adapter = RecordingAdapter()
            worker = self.worker(directory, client, adapter)
            worker.spool.set_cooldown("linkedin_jobs", 3600, "429")
            worker.run_campaign(lease())
            self.assertEqual(adapter.calls, [])
            completion = next(post for post in client.posts if post[0].endswith("/complete"))
            self.assertEqual(completion[1]["status"], "throttled")

    def test_caps_multilingual_query_combinations_at_forty(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            client = FakeClient()
            adapter = RecordingAdapter()
            worker = self.worker(directory, client, adapter)
            current = lease()
            multilingual_terms = [
                "développeur web",
                "software engineer",
                "مهندس برمجيات",
                *[f"term-{index}" for index in range(18)],
            ]
            current = Lease(
                run_id=current.run_id,
                lease_token=current.lease_token,
                lease_expires_at=current.lease_expires_at,
                campaign=Campaign(
                    **{
                        **current.campaign.__dict__,
                        "search_terms": multilingual_terms,
                        "locations": ["United Arab Emirates", "Dubai", "Abu Dhabi"],
                    }
                ),
            )
            worker.run_campaign(current)
            self.assertEqual(len(adapter.calls), 40)
            self.assertEqual(
                adapter.calls[:3],
                [
                    ("United Arab Emirates", "développeur web"),
                    ("United Arab Emirates", "software engineer"),
                    ("United Arab Emirates", "مهندس برمجيات"),
                ],
            )
            completion = next(post for post in client.posts if post[0].endswith("/complete"))
            self.assertEqual(completion[1]["progress"]["queryCount"], 40)
            self.assertEqual(completion[1]["progress"]["estimatedRequestCount"], 40)

    def test_switched_off_module_idles_quietly_and_resumes(self) -> None:
        # DISABLED_MODULES=acquisition: the CRM's proxy answers every lease 404.
        off = CRMError(404, "http_404", False)
        with tempfile.TemporaryDirectory() as directory:
            client = ScriptedLeaseClient([off, off, None, off])
            worker = self.worker(directory, client, RecordingAdapter())
            worker.stop_event = StopAfterWaits(4)
            with self.assertLogs("acquisition-worker", level="INFO") as logs:
                worker.run_forever()
            # An hour between leases while it is off, the usual minute once it is back.
            self.assertEqual(worker.stop_event.waits, [3600, 3600, 60, 3600])
            self.assertEqual([r.getMessage() for r in logs.records if r.levelno >= logging.ERROR], [])
            # Said once per spell off, not once a lease.
            self.assertEqual(sum("switched off" in r.getMessage() for r in logs.records), 2)


if __name__ == "__main__":
    unittest.main()
