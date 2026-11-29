from __future__ import annotations

import logging
import os
import signal
import threading

from .config import Settings
from .crm_client import CRMClient
from .linkedin_jobs import LinkedInJobsAdapter
from .runner import LOGGER, Worker
from .spool import DeliverySpool


def main() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    if not os.getenv("ACQUISITION_WORKER_SECRET"):
        # Blank is an install without the acquisition worker, not a broken one:
        # .env.example ships it blank, and docker-compose.deploy.yml runs this
        # service with no profile under `restart: unless-stopped`, so refusing
        # to start restarted the container for ever. Said once, then it waits
        # to be stopped. A secret that is set but short still refuses below.
        stopped = threading.Event()
        signal.signal(signal.SIGTERM, lambda _signum, _frame: stopped.set())
        signal.signal(signal.SIGINT, lambda _signum, _frame: stopped.set())
        LOGGER.warning("ACQUISITION_WORKER_SECRET is not set, so the acquisition worker stays off; set it (32+ characters) and restart to turn it on")
        stopped.wait()
        return
    settings = Settings.from_env()
    worker = Worker(
        settings=settings,
        client=CRMClient(
            settings.crm_origin, settings.secret, settings.http_timeout_seconds
        ),
        spool=DeliverySpool(settings.spool_path),
        adapter=LinkedInJobsAdapter(
            jitter_min_seconds=settings.query_jitter_min_seconds,
            jitter_max_seconds=settings.query_jitter_max_seconds,
        ),
    )
    signal.signal(signal.SIGTERM, lambda _signum, _frame: worker.stop())
    signal.signal(signal.SIGINT, lambda _signum, _frame: worker.stop())
    worker.run_forever()


if __name__ == "__main__":
    main()
