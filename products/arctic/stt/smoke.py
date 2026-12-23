"""Smoke test against a running server: `python3 smoke.py [http://127.0.0.1:9000]`.

Standard library only, so CI runs it on the runner against the built image.
It speaks to the server exactly as its two callers do: the bot's 15 s WAV
chunk with word timing, and Fennec's whole recording as plain json. It
checks every answer carries its timing headers and /health counts it, and
that the bot is not stuck behind Fennec: a chunk sent while an 87 s
recording decodes still comes back within seconds, and /health keeps
answering. A recording whose client hangs up while it waits for a slot is
passed over at its turn, never decoded for nobody.
"""

import http.client
import json
import sys
import threading
import time
import urllib.parse
import urllib.request

from bench import CLIP, at_48k, form, health, post, repeated

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:9000").rstrip("/")
TIMING = ("x-stt-audio-sec", "x-stt-wait-ms", "x-stt-decode-ms")


def check_words(words: list[dict], duration: float) -> None:
    starts = [w["start"] for w in words]
    assert starts == sorted(starts), "word starts go backwards"
    for w in words:
        assert w["word"] and 0 <= w["start"] < w["end"] <= duration + 0.01, w


def check_heard(body: dict) -> None:
    assert "revenue" in body["text"].lower() and "friday" in body["text"].lower(), body["text"]


def timed_health() -> dict:
    t = time.time()
    h = health(BASE)
    took = time.time() - t
    assert took < 2, f"/health took {took:.1f}s while a long recording decoded"
    return h


BOT = [("model", "large-v3-turbo"), ("language", "en"), ("prompt", "earlier chunk tail"),
       ("response_format", "verbose_json"), ("timestamp_granularities[]", "word"),
       ("timestamp_granularities[]", "segment")]
FENNEC = [("model", "small.en"), ("response_format", "verbose_json"), ("timestamp_granularities[]", "word")]

for _ in range(120):
    try:
        with urllib.request.urlopen(f"{BASE}/health", timeout=3) as r:
            if json.load(r).get("status") == "ok":
                break
    except OSError:
        pass
    time.sleep(2)
else:
    sys.exit("server never became healthy")

before = health(BASE)
t = time.time()
status, headers, raw = post(BASE, CLIP, BOT)
assert status == 200, (status, raw[:300])
body = json.loads(raw)
print(f"bot chunk ({time.time() - t:.2f}s): {body['text']}")
check_heard(body)
assert body["segments"] and body["words"], "verbose_json must carry segments and words"
check_words(body["words"], body["duration"])
assert all(h in headers for h in TIMING), f"timing headers missing: {sorted(headers)}"
assert abs(float(headers["x-stt-audio-sec"]) - body["duration"]) < 0.01, headers
after = health(BASE)
assert after["realtime"]["requests"] == before["realtime"]["requests"] + 1, (before, after)
assert after["realtime"]["audio_s"] > before["realtime"]["audio_s"], (before, after)
assert after["cpu_s"] >= before["cpu_s"], (before, after)

# The per-speaker lane posts at 48 kHz; the server resamples.
status, _, raw = post(BASE, at_48k(CLIP), BOT)
assert status == 200, (status, raw[:300])
check_heard(json.loads(raw))
assert abs(json.loads(raw)["duration"] - body["duration"]) < 0.01, "a 48 kHz copy is the same length"

audio, duration = repeated(CLIP, repeats=8, gap_sec=2.0)


def send_long(fields: list[tuple[str, str]], into: dict) -> None:
    into["status"], _, into["raw"] = post(BASE, audio, fields)


def until(ready, what: str) -> None:
    """Poll /health, which must keep answering, until ready(it) holds."""
    for _ in range(100):
        if ready(timed_health()):
            return
        time.sleep(0.1)
    sys.exit(what)


long: dict = {}
fennec = threading.Thread(target=send_long, args=(FENNEC, long))
t = time.time()
fennec.start()
until(lambda h: h["running"]["deferred"], "the long recording never started decoding")
t_chunk = time.time()
status, headers, raw = post(BASE, CLIP, BOT)
took = time.time() - t_chunk
assert status == 200, (status, raw[:300])
print(f"bot chunk beside the long recording ({took:.2f}s, waited {headers['x-stt-wait-ms']} ms)")
assert took < 5, f"a live chunk must not queue behind a long recording, took {took:.1f}s"
while fennec.is_alive():
    timed_health()
    fennec.join(1)

assert long["status"] == 200, (long["status"], long["raw"][:300])
body = json.loads(long["raw"])
words = body["words"]
print(f"long recording, {duration:.0f}s ({time.time() - t:.2f}s): {len(words)} words, last at {words[-1]['start']}s")
check_words(words, duration)
assert body["text"].lower().count("revenue") == 8, "every repeat must be transcribed once"
assert words[-1]["start"] > duration - 12, "VAD pieces must be placed in the whole file, not from zero"
assert health(BASE)["deferred"]["requests"] == before["deferred"]["requests"] + 1

# Fennec's plain json, with a second recording queued behind it whose client
# hangs up while it waits. Its upload is far past the 64 KB at which uvicorn
# stops reading a socket, which is how a hang-up went unseen (server.py).
then = health(BASE)
plain: dict = {}
fennec = threading.Thread(target=send_long, args=([("model", "small.en"), ("response_format", "json")], plain))
fennec.start()
until(lambda h: h["running"]["deferred"], "the plain json recording never started decoding")
url = urllib.parse.urlsplit(BASE)
leaver = http.client.HTTPConnection(url.hostname, url.port)
data, content_type = form(audio, FENNEC)
leaver.request("POST", "/v1/audio/transcriptions", data, {"Content-Type": content_type})
until(lambda h: h["waiting"]["deferred"], "the second recording never queued")
leaver.close()
fennec.join()
assert plain["status"] == 200 and json.loads(plain["raw"])["text"], (plain["status"], plain["raw"][:300])
until(lambda h: h["deferred"]["rejected"] > then["deferred"]["rejected"], "a client that hung up was not passed over")
assert health(BASE)["deferred"]["requests"] == then["deferred"]["requests"] + 1, "decoded for a client that left"
print("a recording whose client hung up while queued was passed over")

status, _, _ = post(BASE, b"not audio at all", BOT)
assert status == 500, f"undecodable audio must be 5xx so the bot keeps word timing, got {status}"

status, _, _ = post(BASE, CLIP, [("response_format", "srt")])
assert status == 400, f"an unsupported format is a 4xx, got {status}"

# Arabic: the model is fetched by this first request, then hears a real clip.
AR_CLIP = (
    "https://huggingface.co/csukuangfj2/sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-1120ms-int8-2026-06-11"
    "/resolve/cba1c96ca5ef0e8393b50584ae153a79145dc492/test_wavs/ar.wav"
)
with urllib.request.urlopen(AR_CLIP, timeout=60) as r:
    arabic = r.read()
status, _, raw = post(BASE, arabic, [("language", "ar"), ("response_format", "verbose_json")], timeout=900)
assert status == 200, (status, raw[:300])
body = json.loads(raw)
print(f"arabic: {body['text']}")
assert "ماذا" in body["text"], body["text"]
assert all(0 <= s["start"] < s["end"] <= body["duration"] + 0.01 for s in body["segments"]), body["segments"]
status, _, raw = post(BASE, CLIP, BOT)
assert status == 200, status
check_heard(json.loads(raw))

print("smoke ok")
