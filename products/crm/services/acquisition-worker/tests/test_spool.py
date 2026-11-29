import tempfile
import unittest
from pathlib import Path

from acquisition_worker.spool import DeliverySpool


class SpoolTest(unittest.TestCase):
    def test_persists_and_acknowledges_delivery(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            spool = DeliverySpool(str(Path(directory) / "spool.db"))
            spool.enqueue("/observations", {"sequence": 1}, "batch-1")
            spool.enqueue("/observations", {"sequence": 1}, "batch-1")
            self.assertEqual(spool.count(), 1)
            item = spool.due()[0]
            self.assertEqual(item.payload, {"sequence": 1})
            spool.acknowledge(item.id)
            self.assertEqual(spool.count(), 0)

    def test_manifest_reconciles_batches_before_completion(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = str(Path(directory) / "spool.db")
            spool = DeliverySpool(path)
            spool.start_run("run-1", "token")
            spool.enqueue("/observations", {"observations": []}, "batch-1", run_id="run-1", kind="batch")
            spool.set_completion("run-1", 1, "/complete", {"status": "succeeded"}, "completion-1")
            self.assertEqual([item.kind for item in spool.due()], ["batch"])
            spool.acknowledge(spool.due()[0].id)
            self.assertEqual([item.kind for item in spool.due()], ["completion"])
            spool.close()
            reopened = DeliverySpool(path)
            self.assertEqual([item.kind for item in reopened.due()], ["completion"])

    def test_permanent_failure_is_blocked(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            spool = DeliverySpool(str(Path(directory) / "spool.db"))
            spool.enqueue("/bad", {}, "bad")
            item = spool.due()[0]
            spool.fail(item, "unprocessable", retryable=False)
            self.assertEqual(spool.due(), [])
            state = spool.connection.execute("SELECT state FROM deliveries WHERE id = ?", (item.id,)).fetchone()[0]
            self.assertEqual(state, "blocked")


if __name__ == "__main__":
    unittest.main()
