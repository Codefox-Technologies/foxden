"""Who decodes next when every slot is busy.

Two tiers, told apart by the length of the audio itself, so neither caller
sends anything new and neither has to deploy first:

  - realtime: up to REALTIME_MAX_SEC of audio. That is everything a meeting
    bot sends: its 15 s chunks and its per-speaker utterances, which
    bot-service/src/config.ts caps at `demux.maxUtteranceMs + preRollMs`
    (test_admission.py keeps that cap a second under this line). Realtime may
    take any slot, goes ahead of deferred work, and waits up to
    REALTIME_WAIT_SEC for a slot. That is just under the bot's own 120 s
    timeout (worker/stt/http.ts), so a busy end-of-meeting flush is not cut
    short: a chunk still waiting at 110 s would rarely have come back in
    time anyway, and the 503 tells the bot so before its own timer does.
  - deferred: anything longer, which in practice is Fennec's whole-call
    recordings. It never holds the slot kept for realtime (one, whenever there
    is more than one), and at most DEFERRED_QUEUE requests wait for a turn.
    One more is answered 503 with Retry-After straight away rather than
    holding a connection open for minutes; Fennec's outbox retries a 503.

A waiter whose client hung up is passed over when its turn comes, so a slot
never decodes for nobody.

Standard library only (asyncio), so its tests run with no model and no web
framework: `python3 -m unittest test_admission`.
"""

from __future__ import annotations

import asyncio
from collections import deque
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager

REALTIME = "realtime"
DEFERRED = "deferred"
TIERS = (REALTIME, DEFERRED)

REALTIME_MAX_SEC = 30.0
REALTIME_WAIT_SEC = 110.0
DEFERRED_QUEUE = 2
RETRY_AFTER_SEC = 15


def tier_of(seconds: float) -> str:
    return REALTIME if seconds <= REALTIME_MAX_SEC else DEFERRED


class Busy(Exception):
    """No slot in time, or no room to wait for one: the caller answers 503."""


class Gone(Busy):
    """The client hung up before its turn. Nobody reads the answer."""


class Admission:
    def __init__(
        self,
        slots: int,
        *,
        realtime_wait: float = REALTIME_WAIT_SEC,
        deferred_queue: int = DEFERRED_QUEUE,
    ) -> None:
        self.slots = max(1, slots)
        # Slots deferred work never holds, so a live chunk always has one that
        # frees within a chunk's decode. None on a one-slot box: deferred work
        # would never run there.
        self.reserved = min(1, self.slots - 1)
        self.realtime_wait = realtime_wait
        self.deferred_queue = deferred_queue
        self.running = {tier: 0 for tier in TIERS}
        self.queues: dict[str, deque[asyncio.Future[None]]] = {tier: deque() for tier in TIERS}

    def waiting(self) -> dict[str, int]:
        return {tier: len(queue) for tier, queue in self.queues.items()}

    def _can_start(self, tier: str) -> bool:
        if sum(self.running.values()) >= self.slots:
            return False
        return tier == REALTIME or self.running[DEFERRED] < self.slots - self.reserved

    def _grant(self) -> None:
        """Hand free slots to waiters: realtime first, oldest first."""
        for tier in TIERS:
            queue = self.queues[tier]
            while queue and self._can_start(tier):
                fut = queue.popleft()
                if not fut.done():
                    self.running[tier] += 1
                    fut.set_result(None)

    def release(self, tier: str) -> None:
        self.running[tier] -= 1
        self._grant()

    async def acquire(self, tier: str, gone: Callable[[], Awaitable[bool]]) -> None:
        """Hold a slot for `tier`, or raise Busy (or Gone). Every return must
        be paired with one release()."""
        queue = self.queues[tier]
        if not queue and self._can_start(tier):
            self.running[tier] += 1
        else:
            if tier == DEFERRED and len(queue) >= self.deferred_queue:
                raise Busy(f"{len(queue)} long requests already waiting")
            fut: asyncio.Future[None] = asyncio.get_running_loop().create_future()
            queue.append(fut)
            try:
                if tier == REALTIME:
                    await asyncio.wait_for(fut, self.realtime_wait)
                else:
                    await fut
            except BaseException as err:
                if fut.done() and not fut.cancelled():
                    # Granted in the same moment it gave up: pass the slot on.
                    self.release(tier)
                else:
                    fut.cancel()
                    if fut in queue:
                        queue.remove(fut)
                if isinstance(err, TimeoutError):
                    raise Busy(f"no slot within {self.realtime_wait:.0f}s") from None
                raise
        try:
            left = await gone()
        except BaseException:
            self.release(tier)
            raise
        if left:
            self.release(tier)
            raise Gone("client left while waiting")

    @asynccontextmanager
    async def slot(self, tier: str, gone: Callable[[], Awaitable[bool]]) -> AsyncIterator[None]:
        await self.acquire(tier, gone)
        try:
            yield
        finally:
            self.release(tier)
