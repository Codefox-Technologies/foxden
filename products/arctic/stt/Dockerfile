# syntax=docker/dockerfile:1.7
# Arctic STT: NVIDIA Parakeet TDT 0.6B v3 (int8 ONNX) behind the OpenAI
# /v1/audio/transcriptions contract. See server.py for why and how.
#
# The weights are baked in, pinned twice: by the Hugging Face revision in the
# URL and by sha256, which BuildKit checks before the layer exists. Nothing is
# downloaded at runtime, so a box never pulls bytes nobody reviewed. They are
# istupakov's ONNX export of nvidia/parakeet-tdt-0.6b-v3 (CC-BY-4.0) and of
# Silero VAD (MIT); NOTICE carries the attribution. Changing either is a
# deliberate act: new revision, new checksums, green smoke test.
#
# Parakeet comes from the smcleod copy of that export: istupakov rewrote the
# original repository's history in December 2026, so the revision these files
# were reviewed at is gone. The checksums did not change, so neither did the bytes.
#
# The Arabic model is the exception: arabic.py fetches it, pinned the same two
# ways, the first time a recording is transcribed in Arabic.

# Python 3.12 on Debian 13, pinned by digest (the tag itself is republished).
FROM python:3.12-slim-trixie@sha256:12316debbfb86890f6b2d825820612741ba527ad5a44e3902759141d572bfe8f

# OpenBLAS (numpy's) gets one thread. Its only work here is the mel filterbank
# matmul in onnx-asr's preprocessor, about 10 ms on one core; with a worker per
# core, the idle workers spin about 0.7 CPU-s after every request. onnxruntime
# keeps its own pool (STT_THREADS) and is unaffected. server.py sets it too.
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_DISABLE_PIP_VERSION_CHECK=1 OPENBLAS_NUM_THREADS=1
RUN useradd --system --uid 10001 --no-create-home stt && install -d -o stt /var/lib/stt
WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# ADD writes a downloaded file 0600 root, so --chmod makes the weights
# readable by the stt user in the layer that holds them. A RUN chmod after it
# would copy all 670 MB into a second layer. BuildKit applies --chmod to the
# parent directories ADD creates as well, and 0644 on a directory drops the
# search bit, so the stt user could not open /models/parakeet-tdt-0.6b-v3.
# The directories are made first, 0755 in an empty layer, and ADD only fills
# them.
RUN mkdir -p -m 0755 /models/parakeet-tdt-0.6b-v3 /models/silero-vad
ADD --chmod=0644 --checksum=sha256:666903c76b9798caf2c210afd4f6cd60b08a8dbf9800ec8d7a3bc0d2148ac466 https://huggingface.co/smcleod/parakeet-tdt-0.6b-v3-int8/resolve/2457ef738b36ee986b1b3bfebd5eedd0097b824a/config.json /models/parakeet-tdt-0.6b-v3/config.json
ADD --chmod=0644 --checksum=sha256:d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d https://huggingface.co/smcleod/parakeet-tdt-0.6b-v3-int8/resolve/2457ef738b36ee986b1b3bfebd5eedd0097b824a/vocab.txt /models/parakeet-tdt-0.6b-v3/vocab.txt
ADD --chmod=0644 --checksum=sha256:eea7483ee3d1a30375daedc8ed83e3960c91b098812127a0d99d1c8977667a70 https://huggingface.co/smcleod/parakeet-tdt-0.6b-v3-int8/resolve/2457ef738b36ee986b1b3bfebd5eedd0097b824a/decoder_joint-model.int8.onnx /models/parakeet-tdt-0.6b-v3/decoder_joint-model.int8.onnx
ADD --chmod=0644 --checksum=sha256:6139d2fa7e1b086097b277c7149725edbab89cc7c7ae64b23c741be4055aff09 https://huggingface.co/smcleod/parakeet-tdt-0.6b-v3-int8/resolve/2457ef738b36ee986b1b3bfebd5eedd0097b824a/encoder-model.int8.onnx /models/parakeet-tdt-0.6b-v3/encoder-model.int8.onnx
ADD --chmod=0644 --checksum=sha256:1094039d370c82889582ba739a3d1caac5754c8b3a17a66a534200c9f72086e2 https://huggingface.co/istupakov/silero-vad-onnx/resolve/b3e3ee3cce4c11ceb63b1a0b229d916069c1ddf6/config.json /models/silero-vad/config.json
ADD --chmod=0644 --checksum=sha256:1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3 https://huggingface.co/istupakov/silero-vad-onnx/resolve/b3e3ee3cce4c11ceb63b1a0b229d916069c1ddf6/silero_vad.onnx /models/silero-vad/silero_vad.onnx

COPY LICENSE ./
COPY NOTICE admission.py arabic.py server.py words.py ./
USER stt
EXPOSE 9000
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:9000/health', timeout=4)"]
CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "9000", "--no-access-log"]
