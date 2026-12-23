"""Arabic for whole recordings: NVIDIA Nemotron 3.5 ASR Streaming 0.6B (int8
ONNX) on sherpa-onnx. Parakeet has no Arabic, so a request that names `ar` is
decoded here and every other request never touches this file's model.

The weights (about 680 MB) are not in the image: an install that never asks
for Arabic never downloads them. The first Arabic request fetches them into
STT_ARABIC_DIR, pinned by Hugging Face revision and by sha256, so a box still
runs only bytes that were reviewed. They live in the container's own layer and
are fetched again after an update. No audio leaves the box: the download is the
only request made.
"""

from __future__ import annotations

import hashlib
import os
import urllib.request
from collections.abc import Iterator

import numpy as np

from words import phrases_of, words_of

MODEL_NAME = "nemotron-3.5-asr-streaming-0.6b"
MODEL_DIR = os.environ.get("STT_ARABIC_DIR", "/var/lib/stt/arabic")
RATE = 16_000
SOURCE = (
    "https://huggingface.co/csukuangfj2/sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-1120ms-int8-2026-06-11"
    "/resolve/cba1c96ca5ef0e8393b50584ae153a79145dc492/"
)
FILES = {
    "encoder.int8.onnx": "2fff2166acaa535bd969fb223c1f0783d71029f143cb298bc54c2afe85abf772",
    "decoder.int8.onnx": "19f9c98fc6d0a2c33a65a43b36fdb2e914c26c0aa9764be3aebc502a1e982fb0",
    "joiner.int8.onnx": "4101c7c679a0bc30483794b27a059e34e79232aa2068d78d51231a22c8b0d7ce",
    "tokens.txt": "729cc103155bafa785f9cd45746cd41cabe97eab7182fc04d594129587958f8a",
}
# The decoder clips a word that touches either edge of what it is given.
LEAD_SEC = 0.5
TAIL_SEC = 3.0
# Pauses shorter than this stay inside one piece, so the decoder keeps context.
PAUSE_MS = 500


def fetch(source: str = SOURCE, files: dict[str, str] = FILES, into: str = MODEL_DIR) -> None:
    """Download what is missing. A file gets its name only once its checksum
    matches, so a cut or altered download is never loaded."""
    os.makedirs(into, exist_ok=True)
    for name, want in files.items():
        path = os.path.join(into, name)
        if os.path.exists(path):
            continue
        part, digest = path + ".part", hashlib.sha256()
        with urllib.request.urlopen(source + name, timeout=60) as src, open(part, "wb") as out:
            while block := src.read(1 << 20):
                digest.update(block)
                out.write(block)
        if digest.hexdigest() != want:
            os.remove(part)
            raise RuntimeError(f"{name}: checksum mismatch")
        os.replace(part, path)


class ArabicEngine:
    def __init__(self, threads: int, vad) -> None:
        import sherpa_onnx  # only an Arabic request pays for the import

        at = lambda name: os.path.join(MODEL_DIR, name)  # noqa: E731
        self.vad = vad
        self.model = sherpa_onnx.OnlineRecognizer.from_transducer(
            encoder=at("encoder.int8.onnx"),
            decoder=at("decoder.int8.onnx"),
            joiner=at("joiner.int8.onnx"),
            tokens=at("tokens.txt"),
            num_threads=threads,
        )

    def _pieces(self, audio: np.ndarray) -> Iterator[tuple[int, int]]:
        lengths = np.array([len(audio)], dtype=np.int64)
        for spans in self.vad.segment_batch(audio[None], lengths, RATE, min_silence_duration_ms=PAUSE_MS):
            yield from spans

    def transcribe(self, audio: np.ndarray) -> list[dict]:
        """Phrases for the whole file, in order. `audio` is 16 kHz mono."""
        phrases: list[dict] = []
        for start, end in self._pieces(audio):
            stream = self.model.create_stream()
            # "auto": a forced "ar" drops English speech entirely, and Arabic meetings switch into English.
            stream.set_option("language", "auto")
            lead, tail = np.zeros(int(LEAD_SEC * RATE), np.float32), np.zeros(int(TAIL_SEC * RATE), np.float32)
            stream.accept_waveform(RATE, np.concatenate([lead, audio[start:end], tail]))
            stream.input_finished()
            while self.model.is_ready(stream):
                self.model.decode_stream(stream)
            r = self.model.get_result_all(stream)
            at, until = start / RATE, end / RATE
            stamps = [min(max(t - LEAD_SEC, 0.0), until - at) for t in r.timestamps]
            phrases += phrases_of(words_of(list(r.tokens), stamps, at, until))
        return phrases
