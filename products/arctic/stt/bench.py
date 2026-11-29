"""Measure the STT server the way Arctic uses it. Standard library only, so it
runs on a CI runner against the built image (arctic-verify.yml, `e2e (stt)`) and from
anywhere that can reach a live server.

  python3 bench.py accuracy [--url URL]
      Word error rate and real-time factor for every fixtures/*.txt reference
      and the .wav beside it, each held to MAX_WER and MAX_RTF below. A
      reference is what the clip says (a person's transcript, or the script
      a synthesized clip was made from), never what the model wrote: a
      reference copied from the output measures nothing.

  python3 bench.py load --streams N [--seconds S] [--force] [--url URL]
      N simulated bots. Each sends a 15 s chunk every 15 s, one at a time as
      the bot's transcription loop does, and a per-speaker utterance between
      them. Reports latency, how long each request queued for a slot, how far
      behind the chunks fell (lag: from a chunk being complete to its words
      coming back), the chunks still unsent at the end, and the server's CPU
      seconds per second of audio. More than 2 streams needs --force: against
      a live server this is real load, beside real meetings.

  python3 bench.py meeting --audio A --ref R [--label L] [--url URL]
  python3 bench.py meeting --dir DIR [--url URL]
      Word error rate on real meeting audio, the live path against a
      candidate, so each accuracy ticket reports its before and after
      against the same number. "live" is the bot's: the recording as 15 s
      chunks, each transcribed on its own and the texts joined in order.
      "candidate" sends the whole file once and lets the server split it on
      silence (its deferred tier): the path a ticket that keeps the whole
      recording and re-transcribes it once proposes. This only measures;
      no engine change, same model. With --dir, every *.wav in DIR that has
      a *.txt beside it is one case, and an overall row per path is added.
      A reference is what the clip says (a person's transcript, or a
      model-drafted one clearly marked until a person has corrected it by
      ear), never what the model wrote.

A bench set lives on the production box that ran the meetings (in a bench
directory such as /opt/arctic-bench): one 16 kHz mono WAV excerpt per meeting, the
reference text beside it named the same with a .txt. Correcting a drafted
reference is a one-liner for the operator: edit the .txt by ear, keeping
the words as heard, dropping and adding nothing; punctuation and case are
optional, the scorer ignores them.

Both print markdown, so CI appends the output to the step summary as it is.
smoke.py borrows the request and WAV helpers.
"""

from __future__ import annotations

import argparse
import io
import json
import math
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
import wave
from array import array
from pathlib import Path

FIXTURES = Path(__file__).parent / "fixtures"
CLIP = (FIXTURES / "meeting.wav").read_bytes()
CHUNK_SEC = 15.0

# The most word error each fixture may show: what it measured, plus a margin
# so a regression fails and noise does not.
#   meeting  0.05 (1 of 21 words: "back" for "deck"), plus one word. Measured
#            against the real server. The clip is espeak-ng
#            (GPL-3.0 software whose speech output carries no licence
#            restriction) reading meeting.txt's script, its numbers spoken
#            ("two point four million, up eighteen percent") and written
#            there as a transcript writes them; it replaces a macOS voice
#            clip that could not be redistributed. To reproduce it:
#              espeak-ng -v en-us -s 150 -w raw.wav "<the script, numbers spoken>"
#              ffmpeg -i raw.wav -ar 16000 -ac 1 -c:a pcm_s16le meeting.wav
#            (espeak-ng 1.51, Ubuntu 24.04); a different espeak-ng release
#            may not match meeting.wav byte for byte.
MAX_WER = {"meeting": 0.10}
# Seconds in a slot per second of audio. Loose on purpose: a CI runner is two
# shared vCPUs, and this is here to catch a model on the wrong path or thread
# count, not a 10% drift. The CI run, timed from the client: 0.21 for
# the bot chunk (the first request, so with warm-up), 0.25 for the 87 s one.
MAX_RTF = 0.5

# What the bot asks for (bot-service/src/worker/stt/http.ts).
BOT = [
    ("language", "en"),
    ("response_format", "verbose_json"),
    ("timestamp_granularities[]", "word"),
    ("timestamp_granularities[]", "segment"),
]


def form(audio: bytes, fields: list[tuple[str, str]]) -> tuple[bytes, str]:
    """A multipart transcription request's body and its Content-Type."""
    boundary = uuid.uuid4().hex
    body = io.BytesIO()
    for name, value in fields:
        body.write(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
    body.write(f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="chunk.wav"\r\n'.encode())
    body.write(b"Content-Type: audio/wav\r\n\r\n" + audio + f"\r\n--{boundary}--\r\n".encode())
    return body.getvalue(), f"multipart/form-data; boundary={boundary}"


def post(base: str, audio: bytes, fields: list[tuple[str, str]], timeout: float = 300) -> tuple[int, dict, bytes]:
    """One multipart transcription request: status, headers (lower case), body."""
    data, content_type = form(audio, fields)
    req = urllib.request.Request(
        f"{base}/v1/audio/transcriptions", data=data, headers={"Content-Type": content_type}
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, {k.lower(): v for k, v in r.headers.items()}, r.read()
    except urllib.error.HTTPError as e:
        return e.code, {k.lower(): v for k, v in e.headers.items()}, e.read()


def health(base: str, timeout: float = 5) -> dict:
    with urllib.request.urlopen(f"{base}/health", timeout=timeout) as r:
        return json.load(r)


def _pcm(clip: bytes) -> tuple[wave._wave_params, bytes]:
    with wave.open(io.BytesIO(clip)) as w:
        return w.getparams(), w.readframes(w.getnframes())


def _wav(params: wave._wave_params, frames: bytes) -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setparams(params)
        w.writeframes(frames)
    return out.getvalue()


def repeated(clip: bytes, repeats: int, gap_sec: float) -> tuple[bytes, float]:
    """The clip `repeats` times, each followed by `gap_sec` of silence: a long
    recording, which the server splits on silence. Returns it and its length."""
    params, frames = _pcm(clip)
    silence = b"\x00" * int(params.framerate * gap_sec) * params.sampwidth * params.nchannels
    return _wav(params, (frames + silence) * repeats), repeats * (params.nframes / params.framerate + gap_sec)


def padded(clip: bytes, seconds: float) -> bytes:
    """The clip, then silence, `seconds` long in all: one of the bot's chunks."""
    params, frames = _pcm(clip)
    size = int(params.framerate * seconds) * params.sampwidth * params.nchannels
    return _wav(params, frames[:size] + b"\x00" * max(0, size - len(frames)))


def chunks_of(clip: bytes, seconds: float = CHUNK_SEC) -> list[bytes]:
    """A recording the way the bot's ffmpeg segment muxer writes it: chunks of
    exactly `seconds`, the last one the remainder. One WAV per chunk, in
    order; [] for a clip that holds no frames."""
    params, frames = _pcm(clip)
    size = int(params.framerate * seconds) * params.sampwidth * params.nchannels
    return [_wav(params, frames[i:i + size]) for i in range(0, len(frames), size)]


def clip_seconds(clip: bytes) -> float:
    """The clip's length, read from its header."""
    params, _ = _pcm(clip)
    return params.nframes / params.framerate


def at_48k(clip: bytes) -> bytes:
    """A 16 kHz mono 16-bit clip resampled to 48 kHz by linear interpolation:
    the rate the per-speaker lane captures at."""
    params, frames = _pcm(clip)
    assert (params.framerate, params.sampwidth, params.nchannels) == (16000, 2, 1), params
    x = array("h", frames)
    nxt = x[1:] + x[-1:]
    out = array("h", bytes(len(x) * 3 * 2))
    out[0::3] = x
    out[1::3] = array("h", ((2 * a + b) // 3 for a, b in zip(x, nxt)))
    out[2::3] = array("h", ((a + 2 * b) // 3 for a, b in zip(x, nxt)))
    return _wav(params._replace(framerate=48000), out.tobytes())


_EDGES = ".,?!;:\"'()[]“”‘’"


def words(text: str) -> list[str]:
    """Lower case, punctuation trimmed off the ends of each word. A point inside
    a number and a percent sign stay: "2.4" and "18%" are words a transcript can
    get wrong."""
    return [w for w in (t.strip(_EDGES) for t in text.lower().split()) if w]


def wer_counts(reference: str, hypothesis: str) -> tuple[int, int]:
    """The edit distance and the reference's word count, so a set of cases can
    report one WER over all their words: sum the errors, sum the words,
    divide. wer() is the ratio."""
    ref, hyp = words(reference), words(hypothesis)
    if not ref:
        return (0 if not hyp else 1), 1
    above = list(range(len(hyp) + 1))
    for i, r in enumerate(ref, 1):
        row = [i]
        for j, h in enumerate(hyp, 1):
            row.append(min(above[j] + 1, row[j - 1] + 1, above[j - 1] + (r != h)))
        above = row
    return above[-1], len(ref)


def wer(reference: str, hypothesis: str) -> float:
    """Word error rate: substitutions, deletions and insertions over the
    reference's word count, so above 1.0 when the output adds more than the
    reference holds. An empty reference scores 0.0 for empty output, else 1.0."""
    errors, total = wer_counts(reference, hypothesis)
    return errors / total


def pct(values: list[float], p: float) -> float:
    """Nearest-rank percentile; 0.0 for no values."""
    if not values:
        return 0.0
    ranked = sorted(values)
    return ranked[min(len(ranked) - 1, max(0, math.ceil(p / 100 * len(ranked)) - 1))]


def accuracy(base: str) -> bool:
    cases = sorted(FIXTURES.glob("*.txt"))
    post(base, CLIP, BOT)  # warm-up: the first decode pays for onnxruntime's allocations
    print("### STT accuracy\n")
    print("| fixture | audio | words | WER | max WER | RTF | max RTF | |")
    print("|---|---|---|---|---|---|---|---|")
    heard: list[str] = []
    ok = bool(cases)
    for ref_path in cases:
        name, reference = ref_path.stem, ref_path.read_text()
        status, headers, raw = post(base, ref_path.with_suffix(".wav").read_bytes(), BOT)
        if status != 200:
            print(f"| {name} | | | | | | | HTTP {status} |")
            ok = False
            continue
        text = json.loads(raw)["text"]
        audio_sec = float(headers["x-stt-audio-sec"])
        rtf = int(headers["x-stt-decode-ms"]) / 1000 / audio_sec
        score, limit = wer(reference, text), MAX_WER.get(name)
        passed = limit is not None and score <= limit and rtf <= MAX_RTF
        ok = ok and passed
        verdict = "ok" if passed else "no MAX_WER entry" if limit is None else "FAIL"
        print(f"| {name} | {audio_sec:.1f}s | {len(words(reference))} | {score:.2f} | {limit} "
              f"| {rtf:.2f} | {MAX_RTF} | {verdict} |")
        heard.append(f"- {name}: {text}")
    print("\n" + "\n".join(heard) if heard else "\nno fixture has a .txt reference")
    return ok


def load(base: str, streams: int, seconds: float) -> bool:
    chunk, utterance = padded(CLIP, CHUNK_SEC), at_48k(CLIP)
    before = health(base)
    lock = threading.Lock()
    sent: dict[str, list[tuple[int, float, float, float]]] = {"chunk": [], "utterance": []}
    backlog = 0
    start = time.monotonic()
    until = start + seconds

    def send(kind: str, audio: bytes, ready: float) -> None:
        began = time.monotonic()
        status, headers, _ = post(base, audio, BOT, timeout=120)  # the bot's own timeout
        done = time.monotonic()
        with lock:
            sent[kind].append((status, done - began, int(headers.get("x-stt-wait-ms", 0)) / 1000, done - ready))

    def chunks() -> None:
        nonlocal backlog
        k = 1
        while (ready := start + k * CHUNK_SEC) <= until:
            if time.monotonic() >= until:  # behind at the end: what is left is backlog
                with lock:
                    backlog += int((until - ready) // CHUNK_SEC) + 1
                return
            time.sleep(max(0.0, ready - time.monotonic()))
            send("chunk", chunk, ready)
            k += 1

    def utterances() -> None:
        k = 0
        while (at := start + CHUNK_SEC / 2 + k * CHUNK_SEC) <= until:
            time.sleep(max(0.0, at - time.monotonic()))
            send("utterance", utterance, at)
            k += 1

    threads = [threading.Thread(target=f) for _ in range(streams) for f in (chunks, utterances)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    after = health(base)

    print(f"### STT load: {streams} stream(s) for {seconds:.0f}s\n")
    print("| request | sent | failed | latency p50 | p95 | slot wait p95 | lag p50 | p95 | max |")
    print("|---|---|---|---|---|---|---|---|---|")
    failed = 0
    for kind, label in (("chunk", f"chunk, {CHUNK_SEC:.0f}s"), ("utterance", "utterance, 9s at 48 kHz")):
        rows = sent[kind]
        bad = sum(1 for r in rows if r[0] != 200)
        failed += bad
        latency, wait, lag = ([r[i] for r in rows] for i in (1, 2, 3))
        # Lag is a chunk's measure: utterances do not queue behind each other.
        lags = [f"{pct(lag, 50):.1f}s", f"{pct(lag, 95):.1f}s", f"{max(lag, default=0):.1f}s"]
        cells = [label, len(rows), bad]
        cells += [f"{pct(latency, 50):.1f}s", f"{pct(latency, 95):.1f}s", f"{pct(wait, 95):.1f}s"]
        print("| " + " | ".join(map(str, cells + (lags if kind == "chunk" else ["-"] * 3))) + " |")
    audio = sum(after[t]["audio_s"] - before[t]["audio_s"] for t in ("realtime", "deferred"))
    cpu = after["cpu_s"] - before["cpu_s"]
    print(f"\nBacklog at the end: {backlog} chunk(s). Server CPU: {cpu:.1f}s for {audio:.0f}s of audio"
          f" ({cpu / audio if audio else 0:.2f} CPU s per audio s).")
    return failed == 0


def bench_set(directory: Path) -> list[tuple[str, Path, Path]]:
    """The cases in a bench-set directory: every *.wav with the *.txt beside
    it, as (label, wav path, reference path). A wav without its reference is
    not a case; the caller says so rather than guessing a text for it."""
    cases = []
    for wav in sorted(directory.glob("*.wav")):
        ref = wav.with_suffix(".txt")
        if ref.exists():
            cases.append((wav.stem, wav, ref))
    return cases


def transcribe(base: str, audio: bytes) -> tuple[str, float]:
    """One request's text and the decode seconds the server reports spending
    on it. A non-200 raises: a caller that keeps measuring prints why."""
    status, headers, raw = post(base, audio, BOT)
    if status != 200:
        raise RuntimeError(f"HTTP {status}: {raw[:120].decode(errors='replace')}")
    return json.loads(raw)["text"], int(headers["x-stt-decode-ms"]) / 1000


def measure(base: str, clip: bytes, reference: str) -> list[dict]:
    """One case through both paths, a row per path. A row carries the path's
    name, its chunk count, the audio seconds it sent, the reference's word
    count, the WER over it, and decode seconds per audio second. "live" is
    the bot's: 15 s chunks, one request each, the texts joined in order.
    "candidate" is one request for the whole file."""
    rows = []
    for path, chunks in (("live", chunks_of(clip)), ("candidate", [clip])):
        texts, decode = [], 0.0
        for chunk in chunks:
            text, spent = transcribe(base, chunk)
            texts.append(text)
            decode += spent
        errors, total = wer_counts(reference, " ".join(texts))
        audio = clip_seconds(clip)
        rows.append({"path": path, "chunks": len(chunks), "audio": audio, "words": total,
                     "errors": errors, "wer": errors / total if total else 0.0,
                     "rtf": decode / audio if audio else 0.0})
    return rows


def meeting(base: str, cases: list[tuple[str, Path, Path]]) -> bool:
    """WER on real meeting audio: a row per case and path, and, when the set
    holds more than one case, one overall row per path over all the words.
    Only measures: nothing here is a gate. False when a case failed or none
    was given, so a script notices an incomplete baseline."""
    post(base, CLIP, BOT)  # warm-up: the first decode pays for onnxruntime's allocations
    print("### WER on real meetings\n")
    print("| meeting | path | audio | chunks | ref words | WER | RTF |")
    print("|---|---|---|---|---|---|---|")
    # Per path: errors, reference words, audio seconds, decode seconds.
    totals: dict[str, list[float]] = {p: [0, 0, 0.0, 0.0] for p in ("live", "candidate")}
    ok = bool(cases)
    for label, wav_path, ref_path in cases:
        try:
            rows = measure(base, wav_path.read_bytes(), ref_path.read_text())
        except (RuntimeError, OSError) as e:
            print(f"| {label} | | | | | | {e} |")
            ok = False
            continue
        for row in rows:
            print(f"| {label} | {row['path']} | {row['audio']:.0f}s | {row['chunks']} "
                  f"| {row['words']} | {row['wer']:.3f} | {row['rtf']:.2f} |")
            t = totals[row["path"]]
            t[0] += row["errors"]
            t[1] += row["words"]
            t[2] += row["audio"]
            t[3] += row["rtf"] * row["audio"]
    if len(cases) > 1:
        for path, (errors, total, audio, decode) in totals.items():
            if not total:
                continue
            print(f"| overall | {path} | {audio:.0f}s | | {int(total)} "
                  f"| {errors / total:.3f} | {decode / audio if audio else 0.0:.2f} |")
    return ok


def main() -> int:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--url", default="http://127.0.0.1:9000")
    ap = argparse.ArgumentParser(description="Measure Arctic's STT server.")
    modes = ap.add_subparsers(dest="mode", required=True)
    modes.add_parser("accuracy", parents=[common], help="WER and RTF per fixture, gated")
    lp = modes.add_parser("load", parents=[common], help="simulated bots against the server")
    lp.add_argument("--streams", type=int, default=1)
    lp.add_argument("--seconds", type=float, default=60.0)
    lp.add_argument("--force", action="store_true", help="allow more than 2 streams")
    mp = modes.add_parser("meeting", parents=[common], help="WER on real meeting audio, live path vs candidate")
    mp.add_argument("--audio", type=Path, help="one case's WAV (with --ref)")
    mp.add_argument("--ref", type=Path, help="the case's reference text")
    mp.add_argument("--label", help="the case's name in the table (default: the audio's stem)")
    mp.add_argument("--dir", type=Path, help="a bench-set directory: every *.wav with the *.txt beside it")
    args = ap.parse_args()
    base = args.url.rstrip("/")
    if args.mode == "accuracy":
        return 0 if accuracy(base) else 1
    if args.mode == "meeting":
        if args.audio is not None:
            well_formed = args.ref is not None and args.dir is None
            cases = [(args.label or args.audio.stem, args.audio, args.ref)]
        elif args.dir is not None:
            well_formed = args.ref is None
            cases = bench_set(args.dir)
            if well_formed and not cases:
                print(f"no *.wav with a *.txt beside it under {args.dir}", file=sys.stderr)
                return 2
        else:
            well_formed = False
            cases = []
        if not well_formed:
            print("meeting takes --audio with --ref, or --dir alone.", file=sys.stderr)
            return 2
        return 0 if meeting(base, cases) else 1
    if args.streams > 2 and not args.force:
        print(f"{args.streams} streams is real load on a shared box; pass --force to mean it.", file=sys.stderr)
        return 2
    return 0 if load(base, args.streams, args.seconds) else 1


if __name__ == "__main__":
    sys.exit(main())
