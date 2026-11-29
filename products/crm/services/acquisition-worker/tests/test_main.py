from __future__ import annotations

import os
import signal
import subprocess
import sys
import threading
import unittest
from pathlib import Path

WORKER_DIR = Path(__file__).resolve().parents[1]


def start(secret: str | None) -> subprocess.Popen:
    """The worker's real entry point, as its container runs it."""
    env = {key: value for key, value in os.environ.items() if key != "ACQUISITION_WORKER_SECRET"}
    if secret is not None:
        env["ACQUISITION_WORKER_SECRET"] = secret
    env["PYTHONPATH"] = str(WORKER_DIR)
    return subprocess.Popen(
        [sys.executable, "-m", "acquisition_worker.main"],
        cwd=WORKER_DIR,
        env=env,
        stderr=subprocess.PIPE,
        text=True,
    )


class MissingSecretTest(unittest.TestCase):
    """docker-compose.deploy.yml runs this service with no profile under
    `restart: unless-stopped`, and .env.example ships the secret blank, so a
    worker that exits on a blank secret restarts for ever, a traceback a time."""

    def assert_idles_until_stopped(self, secret: str | None) -> None:
        proc = start(secret)
        # A worker that never stops must fail the test, not hang the run.
        timer = threading.Timer(30, proc.kill)
        timer.start()
        try:
            first = proc.stderr.readline()
            self.assertIn("WARNING", first)
            self.assertIn("ACQUISITION_WORKER_SECRET is not set", first)
            self.assertIsNone(proc.poll(), "it exited instead of idling")
            proc.send_signal(signal.SIGTERM)
            rest = proc.stderr.read()
            self.assertEqual(proc.wait(), 0)
            # Said once, and no traceback on the way out.
            self.assertNotIn("WARNING", rest)
            self.assertNotIn("Traceback", rest)
        finally:
            timer.cancel()
            if proc.poll() is None:
                proc.kill()
                proc.wait()
            proc.stderr.close()

    def test_blank_secret_idles_with_one_warning_until_stopped(self) -> None:
        self.assert_idles_until_stopped("")

    def test_unset_secret_idles_the_same_way(self) -> None:
        self.assert_idles_until_stopped(None)

    def test_a_secret_that_is_set_but_short_still_refuses(self) -> None:
        proc = start("too-short")
        _, err = proc.communicate(timeout=30)
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("ACQUISITION_WORKER_SECRET must be at least 32 characters", err)


if __name__ == "__main__":
    unittest.main()
