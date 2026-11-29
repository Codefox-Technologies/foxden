"""`python3 -m unittest test_admission` from this directory. Standard library only.

The last two tests read the bot's source: the realtime tier is defined against
the bot's longest clip and its STT timeout, so a change to either lands here
(arctic-verify.yml's `changes` job selects `e2e (stt)` on both files for that reason).
"""

import asyncio
import re
import unittest
from pathlib import Path

from admission import (
    DEFERRED,
    REALTIME,
    REALTIME_MAX_SEC,
    REALTIME_WAIT_SEC,
    Admission,
    Busy,
    Gone,
    tier_of,
)

BOT = Path(__file__).resolve().parent.parent / "bot-service" / "src"


async def here() -> bool:
    return False


async def left() -> bool:
    return True


async def settle() -> None:
    for _ in range(5):
        await asyncio.sleep(0)


class Tiers(unittest.TestCase):
    def test_thirty_seconds_is_still_realtime(self):
        self.assertEqual(tier_of(15.0), REALTIME)
        self.assertEqual(tier_of(30.0), REALTIME)
        self.assertEqual(tier_of(30.001), DEFERRED)
        self.assertEqual(tier_of(2400.0), DEFERRED)


class Slots(unittest.IsolatedAsyncioTestCase):
    async def test_a_long_request_leaves_a_slot_for_realtime(self):
        gate = Admission(2)
        await gate.acquire(DEFERRED, here)
        second = asyncio.create_task(gate.acquire(DEFERRED, here))
        await settle()
        self.assertFalse(second.done(), "a second long request must not take the realtime slot")
        await asyncio.wait_for(gate.acquire(REALTIME, here), 0.5)
        gate.release(DEFERRED)
        await asyncio.wait_for(second, 0.5)
        self.assertEqual(gate.running, {REALTIME: 1, DEFERRED: 1})

    async def test_one_slot_still_runs_long_requests(self):
        gate = Admission(1)
        await asyncio.wait_for(gate.acquire(DEFERRED, here), 0.5)
        live = asyncio.create_task(gate.acquire(REALTIME, here))
        await settle()
        self.assertFalse(live.done())
        gate.release(DEFERRED)
        await asyncio.wait_for(live, 0.5)
        self.assertEqual(gate.running, {REALTIME: 1, DEFERRED: 0})

    async def test_realtime_goes_ahead_of_an_earlier_long_request(self):
        gate = Admission(1)
        await gate.acquire(REALTIME, here)
        long = asyncio.create_task(gate.acquire(DEFERRED, here))
        await settle()
        live = asyncio.create_task(gate.acquire(REALTIME, here))
        await settle()
        gate.release(REALTIME)
        await asyncio.wait_for(live, 0.5)
        self.assertFalse(long.done())
        gate.release(REALTIME)
        await asyncio.wait_for(long, 0.5)

    async def test_a_full_long_queue_is_refused_at_once(self):
        gate = Admission(2)
        await gate.acquire(DEFERRED, here)
        waiting = [asyncio.create_task(gate.acquire(DEFERRED, here)) for _ in range(2)]
        await settle()
        with self.assertRaises(Busy) as refused:
            await asyncio.wait_for(gate.acquire(DEFERRED, here), 0.5)
        self.assertNotIsInstance(refused.exception, Gone)
        self.assertEqual(gate.waiting(), {REALTIME: 0, DEFERRED: 2})
        for task in waiting:
            task.cancel()
        await settle()
        self.assertEqual(gate.waiting(), {REALTIME: 0, DEFERRED: 0})

    async def test_realtime_waits_its_limit_then_is_busy(self):
        gate = Admission(1, realtime_wait=0.05)
        await gate.acquire(REALTIME, here)
        loop = asyncio.get_running_loop()
        started = loop.time()
        with self.assertRaises(Busy):
            await gate.acquire(REALTIME, here)
        self.assertGreaterEqual(loop.time() - started, 0.05)
        self.assertEqual(gate.waiting()[REALTIME], 0)
        gate.release(REALTIME)
        self.assertEqual(gate.running[REALTIME], 0)

    async def test_a_client_that_left_is_passed_over(self):
        gate = Admission(1)
        await gate.acquire(REALTIME, here)
        gone = asyncio.create_task(gate.acquire(REALTIME, left))
        await settle()
        stays = asyncio.create_task(gate.acquire(REALTIME, here))
        await settle()
        gate.release(REALTIME)
        with self.assertRaises(Gone):
            await asyncio.wait_for(gone, 0.5)
        await asyncio.wait_for(stays, 0.5)
        self.assertEqual(gate.running[REALTIME], 1)

    async def test_a_failed_decode_gives_the_slot_back(self):
        gate = Admission(1)
        with self.assertRaises(RuntimeError):
            async with gate.slot(REALTIME, here):
                raise RuntimeError("decode failed")
        self.assertEqual(gate.running[REALTIME], 0)
        await asyncio.wait_for(gate.acquire(REALTIME, here), 0.5)

    async def test_a_cancelled_waiter_leaves_the_queue(self):
        gate = Admission(1)
        await gate.acquire(REALTIME, here)
        waiter = asyncio.create_task(gate.acquire(REALTIME, here))
        await settle()
        waiter.cancel()
        await settle()
        self.assertEqual(gate.waiting()[REALTIME], 0)
        gate.release(REALTIME)
        self.assertEqual(gate.running[REALTIME], 0)

    async def test_a_slot_granted_as_the_waiter_gives_up_is_not_lost(self):
        gate = Admission(1)
        await gate.acquire(REALTIME, here)
        waiter = asyncio.create_task(gate.acquire(REALTIME, here))
        await settle()
        gate.release(REALTIME)  # grants the waiter's slot...
        waiter.cancel()  # ...and it is cancelled before it runs again
        with self.assertRaises(asyncio.CancelledError):
            await waiter
        self.assertEqual(gate.running[REALTIME], 0)


class AgainstTheBot(unittest.TestCase):
    def test_every_per_speaker_clip_is_realtime(self):
        source = (BOT / "config.ts").read_text()
        demux = re.search(r"\bdemux:\s*\{(.*?)\}", source, re.S)
        self.assertIsNotNone(demux, "demux block not found in bot-service/src/config.ts")
        values = {k: int(v.replace("_", "")) for k, v in re.findall(r"(\w+):\s*([\d_]+)\s*,", demux.group(1))}
        longest_ms = values["maxUtteranceMs"] + values["preRollMs"]
        self.assertLessEqual(
            longest_ms,
            REALTIME_MAX_SEC * 1000 - 1000,
            "the lane's longest clip must stay a second under the realtime cutoff, or its "
            "utterances queue behind Fennec's calls and get 503s: raise REALTIME_MAX_SEC with it",
        )

    def test_realtime_gives_up_just_before_the_bot_does(self):
        source = (BOT / "worker" / "stt" / "http.ts").read_text()
        found = re.search(r"AbortSignal\.timeout\(\s*([\d_]+)\s*\)", source)
        self.assertIsNotNone(found, "the bot's STT timeout was not found in worker/stt/http.ts")
        bot_sec = int(found.group(1).replace("_", "")) / 1000
        self.assertLessEqual(REALTIME_WAIT_SEC, bot_sec - 5, "a 503 must reach the bot before it gives up")
        self.assertGreaterEqual(
            REALTIME_WAIT_SEC,
            bot_sec - 15,
            "a shorter wait turns a chunk the bot would still have taken into a lost one",
        )


if __name__ == "__main__":
    unittest.main()
