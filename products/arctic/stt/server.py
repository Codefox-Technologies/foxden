"""Arctic's speech-to-text server: NVIDIA Parakeet TDT 0.6B v3 (int8 ONNX)
behind the OpenAI `/v1/audio/transcriptions` contract.

Two callers already speak that contract and neither changes:
  - the bot (bot-service/src/worker/stt/http.ts) posts 15 s WAV chunks and
    asks for `verbose_json` with `timestamp_granularities[]=word`, reading
    `text`, `segments[].start/end/text` and `words[].start/end/word`;
  - Fennec's call transcription (products/crm/src/modules/calls/transcription.ts)
    posts whole call recordings and reads `text` from plain `json`.

Parakeet replaced faster-whisper `large-v3-turbo` here: on the Open ASR
Leaderboard it makes about a third fewer errors on meeting audio (AMI 9.42 vs
13.88) and runs several times faster on CPU. The request fields Whisper used
and Parakeet has no use for are accepted and ignored: `model` (this server
runs one model), `prompt` (Parakeet takes no prompt), `language` (v3 detects
it; the value is echoed back). The one exception is `language=ar`, which
Parakeet cannot hear: arabic.py decodes it, with a model fetched the first time
anyone asks. It answers phrases, never words.

Status codes matter to the bot: a 4xx makes it stop asking for word timing
for the rest of the meeting (http.ts, "sticky downgrades"). So a request the
server cannot serve because of the AUDIO answers 5xx, and 4xx is kept for a
request shape this server does not speak (an unknown response_format). A
request that found no free slot in time is a 503 (admission.py says who
waits, and how long).

Every transcription answers with x-stt-audio-sec, x-stt-wait-ms (queued for a
slot) and x-stt-decode-ms (in the slot); /health carries the running totals
per tier and the process's CPU seconds. bench.py reads both.

Memory. The model is about 670 MB of int8 weights, and that is all this
process keeps between requests. Measured on an 8 vCPU server (1 Dec 2026, the
production image in a capped scratch container, 15 s and 28 s chunks, two at
once, a 600 s recording through the VAD and 73 LibriSpeech utterances):
onnxruntime's CPU arena and glibc's per-thread heaps had kept 1.7 GB after
that run, and production had reached 2.95 GB idle with a 4.0 GB peak.
With the arena off and the heap trimmed after each decode, the same run
ends at 750 MB with a 1.16 GB peak, the same words and the same real-time
factor (0.154 against 0.150). Meetings come in bursts (most start between 9
and 11 London time), so after STT_IDLE_UNLOAD_SEC with nothing to do the
model is dropped as well (about 100 MB left) and loaded again by the next
request, which costs it 3 to 5 s of a bot timeout of 120 s.
"""

from __future__ import annotations

import asyncio
import ctypes
import gc
import io
import logging
import os
import time
from contextlib import asynccontextmanager

# Before numpy loads, or its OpenBLAS starts a worker per core that spins after
# every request (the Dockerfile says why). The image sets this already; this
# covers a server started outside it.
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")

import numpy as np
import onnx_asr
import onnxruntime as ort
import soundfile as sf
from fastapi import FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.responses import JSONResponse, PlainTextResponse
from starlette.concurrency import run_in_threadpool

from arabic import RATE as ARABIC_RATE
from arabic import ArabicEngine, fetch
from admission import RETRY_AFTER_SEC, TIERS, Admission, Busy, tier_of
from words import segments_of, words_of

MODEL_NAME = "parakeet-tdt-0.6b-v3"
MODEL_DIR = os.environ.get("STT_MODEL_DIR", "/models/parakeet-tdt-0.6b-v3")
VAD_DIR = os.environ.get("STT_VAD_DIR", "/models/silero-vad")
# onnxruntime threads per request, and how many requests decode at once.
# 2 x 2 keeps four cores for the bot fleet on an 8-core box.
THREADS = int(os.environ.get("STT_THREADS", "2"))
PARALLEL = int(os.environ.get("STT_PARALLEL", "2"))
# Audio longer than this is split on silence first. Parakeet attends over the
# whole input, so a 40-minute call in one pass costs memory the box does not
# have; the bot's chunks (15 s, utterances up to 28 s) stay one pass.
VAD_OVER_SEC = float(os.environ.get("STT_VAD_OVER_SEC", "30"))
# Seconds with no request before the model is dropped from memory; 0 keeps it.
IDLE_UNLOAD_SEC = float(os.environ.get("STT_IDLE_UNLOAD_SEC", "600"))

log = logging.getLogger("stt")

try:
    _libc = ctypes.CDLL("libc.so.6")
except OSError:  # not glibc (a developer's Mac): nothing to trim
    _libc = None


def trim() -> None:
    """Hand the heap's free pages back to the OS. glibc keeps what a decode
    freed in per-thread arenas, and every request runs on whichever
    threadpool thread is free, so without this the process only grows."""
    if _libc is not None:
        _libc.malloc_trim(0)


def decode(data: bytes) -> tuple[np.ndarray, int]:
    """Any container libsndfile reads (WAV, FLAC, OGG, MP3) to mono float32."""
    audio, rate = sf.read(io.BytesIO(data), dtype="float32", always_2d=True)
    return audio.mean(axis=1), rate


def session_options(threads: int) -> ort.SessionOptions:
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = threads
    opts.inter_op_num_threads = 1
    # No arena and no memory patterns: onnxruntime would otherwise keep the
    # largest activations it ever saw (a 30 s pass, two at once) for good.
    # Measured: no change in speed (module docstring).
    opts.enable_cpu_mem_arena = False
    opts.enable_mem_pattern = False
    return opts


class Engine:
    def __init__(self) -> None:
        opts = session_options(THREADS)
        # Silero is a small model: one thread is all it needs. Left unset,
        # onnxruntime sizes its pool to every core on the box, and those
        # threads spin between calls against the decoders and the bot fleet.
        vad_opts = session_options(1)
        cpu = ["CPUExecutionProvider"]
        model = onnx_asr.load_model(
            "nemo-parakeet-tdt-0.6b-v3", MODEL_DIR, quantization="int8", providers=cpu, sess_options=opts
        )
        vad = onnx_asr.load_vad("silero", VAD_DIR, providers=cpu, sess_options=vad_opts)
        self.vad = vad
        self.short = model.with_timestamps()
        self.long = model.with_vad(vad).with_timestamps()

    def transcribe(self, audio: np.ndarray, rate: int) -> list[dict]:
        """Words for the whole file, in order. Called only while holding an
        admission slot, which is what bounds how many run at once."""
        duration = len(audio) / rate
        if duration < 0.1:
            return []
        try:
            if duration <= VAD_OVER_SEC:
                r = self.short.recognize(audio, sample_rate=rate)
                return words_of(r.tokens or [], r.timestamps or [], 0.0, duration)
            words: list[dict] = []
            for seg in self.long.recognize(audio, sample_rate=rate):
                # The VAD adapter times each piece from its own start.
                words += words_of(seg.tokens or [], seg.timestamps or [], seg.start, seg.end)
            return words
        finally:
            trim()


def load_engine() -> Engine:
    loaded = Engine()
    trim()  # parsing the model leaves about 280 MB freed but held
    return loaded


engine: Engine | None = None
arabic: ArabicEngine | None = None
loading = asyncio.Lock()
fetching = asyncio.Lock()
in_flight = 0  # requests between arriving and answering
last_used = time.monotonic()
admission = Admission(PARALLEL)
# Running totals since start, per tier: what bench.py and an operator read.
# wait_s is time queued for a slot, busy_s time holding one; rejected counts 503s.
totals = {
    tier: {"requests": 0, "audio_s": 0.0, "wait_s": 0.0, "busy_s": 0.0, "max_wait_s": 0.0, "rejected": 0}
    for tier in TIERS
}


async def ready_engine() -> Engine:
    """The loaded model, loading it first if the idle reaper dropped it."""
    global engine
    async with loading:
        if engine is None:
            started = time.monotonic()
            engine = await run_in_threadpool(load_engine)
            log.warning("stt reloaded in %.1fs", time.monotonic() - started)
        return engine


async def ready_arabic() -> ArabicEngine:
    """The Arabic model, loaded on its first request and dropped with Parakeet."""
    global arabic
    parakeet = await ready_engine()  # its silence detector cuts the recording up
    async with loading:
        if arabic is None:
            arabic = await run_in_threadpool(ArabicEngine, THREADS, parakeet.vad)
            log.warning("stt arabic loaded")
        return arabic


def transcribe_arabic(model: ArabicEngine, audio: np.ndarray) -> list[dict]:
    try:
        return model.transcribe(audio)
    finally:
        trim()


async def unload_when_idle() -> None:
    global engine, arabic
    while True:
        await asyncio.sleep(min(30.0, IDLE_UNLOAD_SEC))
        # Decided and done on the event loop, where in_flight changes, so no
        # request can start between the check and the drop. A decode already
        # running holds its own reference to the engine.
        if engine is not None and in_flight == 0 and time.monotonic() - last_used >= IDLE_UNLOAD_SEC:
            engine = arabic = None
            gc.collect()
            trim()
            log.warning("stt unloaded after %.0fs idle", IDLE_UNLOAD_SEC)


@asynccontextmanager
async def lifespan(_: FastAPI):
    global engine
    # Loaded at start, not on first use, so a model that cannot load fails
    # the health check at deploy time instead of on a live meeting.
    engine = load_engine()
    log.warning("stt ready: %s int8, %d threads x %d parallel", MODEL_NAME, THREADS, PARALLEL)
    reaper = asyncio.create_task(unload_when_idle()) if IDLE_UNLOAD_SEC > 0 else None
    yield
    if reaper is not None:
        reaper.cancel()


app = FastAPI(title="Arctic STT", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


@app.get("/health")
async def health() -> dict:
    # Answers while the model is unloaded too: it is still ready to serve
    # (lifespan proved it loads), it just loads again first.
    return {
        "status": "ok",
        "model": MODEL_NAME,
        "loaded": engine is not None,
        "slots": admission.slots,
        "running": dict(admission.running),
        "waiting": admission.waiting(),
        "cpu_s": round(time.process_time(), 1),
        **{tier: {k: round(v, 1) for k, v in counts.items()} for tier, counts in totals.items()},
    }


@app.get("/v1/models")
def models() -> dict:
    return {"object": "list", "data": [{"id": MODEL_NAME, "object": "model", "owned_by": "nvidia"}]}


@app.post("/v1/audio/transcriptions")
async def transcriptions(
    request: Request,
    response: Response,
    file: UploadFile = File(...),
    response_format: str = Form("json"),
    language: str | None = Form(None),
) -> object:
    if response_format not in ("json", "text", "verbose_json"):
        raise HTTPException(400, f"response_format {response_format!r} is not supported")
    form = await request.form()
    granularities = form.getlist("timestamp_granularities[]") or form.getlist("timestamp_granularities")

    data = await file.read()
    try:
        audio, rate = await run_in_threadpool(decode, data)
    except Exception as err:  # noqa: BLE001 — libsndfile raises several types
        # 5xx on purpose: see the module docstring. The decoder's own words stay in the log.
        log.warning("undecodable audio (%d bytes, %s): %s", len(data), file.filename, err)
        return JSONResponse({"error": {"message": "could not decode audio"}}, status_code=500)

    # Reading an upload of more than 64 KB can leave uvicorn's socket paused,
    # and nothing resumes it while the request queues: a client that hung up
    # would go unseen, and its slot would decode for nobody. One check here
    # resumes reading, so admission's check at grant time sees the hang-up.
    await request.is_disconnected()

    in_arabic = language == "ar"
    if in_arabic:
        if rate != ARABIC_RATE:
            return JSONResponse({"error": {"message": "Arabic needs 16 kHz audio"}}, status_code=500)
        try:
            # Before the queue, so a download never holds a decoding slot.
            async with fetching:
                await run_in_threadpool(fetch)
        except Exception as err:  # noqa: BLE001 - network, disk or checksum: all worth another try
            log.warning("the Arabic model could not be fetched: %s", err)
            return JSONResponse(
                {"error": {"message": "the Arabic model could not be fetched"}},
                status_code=503,
                headers={"Retry-After": str(RETRY_AFTER_SEC)},
            )

    seconds = len(audio) / rate
    tier = tier_of(seconds)
    counts = totals[tier]
    global in_flight, last_used
    asked = time.monotonic()
    in_flight += 1
    try:
        async with admission.slot(tier, request.is_disconnected):
            granted = time.monotonic()
            if in_arabic:
                words = []
                phrases = await run_in_threadpool(transcribe_arabic, await ready_arabic(), audio)
            else:
                ready = await ready_engine()
                words = await run_in_threadpool(ready.transcribe, audio, rate)
                phrases = segments_of(words)
    except Busy as busy:
        counts["rejected"] += 1
        waited = time.monotonic() - asked
        log.warning("busy: %s request (%.1fs of audio) refused after %.1fs: %s", tier, seconds, waited, busy)
        return JSONResponse(
            {"error": {"message": f"busy: {busy}"}},
            status_code=503,
            headers={"Retry-After": str(RETRY_AFTER_SEC)},
        )
    finally:
        in_flight -= 1
        last_used = time.monotonic()
    wait, busy_for = granted - asked, time.monotonic() - granted
    counts["requests"] += 1
    counts["audio_s"] += seconds
    counts["wait_s"] += wait
    counts["busy_s"] += busy_for
    counts["max_wait_s"] = max(counts["max_wait_s"], wait)
    timing = {
        "x-stt-audio-sec": f"{seconds:.3f}",
        "x-stt-wait-ms": str(round(wait * 1000)),
        "x-stt-decode-ms": str(round(busy_for * 1000)),
    }

    text = " ".join(p["text"] for p in phrases)
    if response_format == "text":
        return PlainTextResponse(text, headers=timing)
    response.headers.update(timing)
    if response_format == "json":
        return {"text": text}
    body = {
        "task": "transcribe",
        "language": language or "auto",
        "duration": round(len(audio) / rate, 3),
        "text": text,
        "segments": [{"id": i, **p} for i, p in enumerate(phrases)],
    }
    if "word" in granularities:
        body["words"] = words
    return body
