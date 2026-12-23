import { createHash, randomUUID } from "node:crypto";
import { AI_TRANSCRIBE_CONTRACT_VERSION, capVocabulary, TRANSCRIBE_META_HEADER, transcribeMetaJson, transcribeSignedBody,
  type AdminTranscribeRequest } from "@codefox/shared/ai/core.ts";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { gatewayRefusal } from "@/lib/ai/gateway";
import { laneHeader } from "./types";
import { SttError, sttStatusError, sttTransportError, type SttAdapter, type SttRequest, type SttResult, type SttSegment } from "./types";

/**
 * Every call is English: a pinned `language=en` stops the model translating an accent it misreads. Groq refuses a file over 25 MB, so
 * a channel is split into pieces under 24 MB (at most 20 minutes), each cut at its quietest moment before the mark. Groq bills at
 * least 10 s per request, so the last two pieces share what is left evenly.
 */
/** Most Cape sends in one request, in bytes (Groq refuses a file over 25 MB; Cape stays under 24 MB, counted in decimal). */
const MAX_REQUEST_BYTES = 24_000_000;

/** How long one request may be at `sampleRate` (16-bit mono), so it stays under the size limit. */
function maxPieceMs(sampleRate: number): number {
  return Math.min(20 * 60_000, Math.floor(((MAX_REQUEST_BYTES - 1024) / (sampleRate * 2)) * 1000));
}

const TIMEOUT_MS = 290_000; // under Node fetch's own 300 s headers timeout
const SEARCH_MS = 30_000, WINDOW_MS = 100;

interface WhisperSegment { start?: unknown; end?: unknown; text?: unknown; avg_logprob?: unknown; no_speech_prob?: unknown }
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function whisperSegments(segments: WhisperSegment[], offset = 0): SttSegment[] {
  return segments.filter(s => finite(s.start) && finite(s.end) && typeof s.text === "string" && s.text.trim())
    .map(s => ({ start: (s.start as number) + offset, end: (s.end as number) + offset, text: (s.text as string).replace(/\s+/g, " ").trim(),
      confidence: finite(s.avg_logprob) ? Math.min(1, Math.exp(s.avg_logprob)) : null, noSpeechProb: finite(s.no_speech_prob) ? s.no_speech_prob : null }));
}

function level(samples: ArrayLike<number>, from: number, to: number): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += samples[i] * samples[i];
  return to > from ? Math.sqrt(sum / (to - from)) : 0;
}

/**
 * In samples. `read(from, to)` gives just those samples: the search windows are all it ever reads, never the whole channel. Once
 * what is left fits in two pieces, the mark is halfway, so the last piece is never a short tail.
 */
async function pieceBounds(frames: number, sampleRate: number, pieceMs: number,
  read: (from: number, to: number) => ArrayLike<number> | Promise<ArrayLike<number>>): Promise<number[]> {
  const per = Math.round((sampleRate * pieceMs) / 1000), win = Math.round((sampleRate * WINDOW_MS) / 1000);
  const search = Math.min(Math.round((sampleRate * SEARCH_MS) / 1000), Math.floor(per / 2));
  const bounds = [0];
  while (frames - bounds.at(-1)! > per) {
    const left = frames - bounds.at(-1)!, step = left <= 2 * per ? Math.min(per, Math.ceil((left + search) / 2)) : per;
    const mark = bounds.at(-1)! + step, from = Math.max(bounds.at(-1)! + win, mark - search);
    const samples = await read(from, mark);
    let best = mark, quietest = Infinity;
    for (let at = 0; from + at + win <= mark; at += win) {
      const l = level(samples, at, at + win);
      if (l <= quietest) { quietest = l; best = from + at + Math.floor(win / 2); }
    }
    bounds.push(best);
  }
  bounds.push(frames);
  return bounds;
}

function wavHead(sampleRate: number, frames: number): Uint8Array<ArrayBuffer> {
  const h = Buffer.alloc(44), data = frames * 2;
  h.write("RIFF", 0); h.writeUInt32LE(36 + data, 4); h.write("WAVE", 8); h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22); h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(data, 40);
  return new Uint8Array(h);
}

interface PieceAnswer { ok: boolean; status: number; body: string }

type PostPiece = (audio: Blob, request: SttRequest, signal: AbortSignal) => Promise<PieceAnswer>;

const GATEWAY_TRANSCRIBE_PATH = "/api/llm/transcribe";

/**
 * The piece is the body; its metadata rides in a header, and the signature covers it and the piece's SHA-256, so a captured
 * signature carries no other audio. Signing reads the piece once, streamed, to hash it.
 */
export function groqGatewayAdapter(config: { origin: string; secret: string; fetchImpl?: typeof fetch; pieceMs?: number }): SttAdapter {
  const base = config.origin.replace(/\/+$/, ""), doFetch = config.fetchImpl ?? fetch;
  return whisperAdapter(config.pieceMs, async (audio, request, signal) => {
    // No model: Admin routes Cape's transcribe tier. `externalUserId` is attribution only: Admin meters the piece on that
    // person's org, and never forwards it.
    const vocabulary = capVocabulary(request.vocabulary ?? []);
    const meta = transcribeMetaJson({ v: AI_TRANSCRIBE_CONTRACT_VERSION, language: request.language, temperature: 0,
      ...(vocabulary.length ? { vocabulary } : {}), requestId: randomUUID(),
      ...(request.externalUserId ? { externalUserId: request.externalUserId } : {}) } satisfies AdminTranscribeRequest);
    const hash = createHash("sha256");
    const reader = audio.stream().getReader();
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) hash.update(chunk.value);
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = signBody(signedGatewayPayload(timestamp, "cape", GATEWAY_TRANSCRIBE_PATH, transcribeSignedBody(meta, hash.digest("hex"))), config.secret);
    const response = await doFetch(`${base}${GATEWAY_TRANSCRIBE_PATH}`, { method: "POST", body: audio, signal, headers: { "content-type": "audio/wav",
      "x-codefox-app": "cape", "x-codefox-timestamp": timestamp, "x-codefox-signature": signature, [TRANSCRIBE_META_HEADER]: meta } });
    return { ok: response.ok, status: response.status, body: await response.text().catch(() => "") };
  });
}

const VIA = "Foxden Admin";

export const UNSAID_MODEL = "unknown";

/**
 * The gateway's own refusal, as a terminal code: Admin refuses before calling the vendor, so nothing was billed. An Admin older than
 * Cape's contract (`contract_version_mismatch`) is retried as an outage. Null for the vendor's own failures, relayed.
 */
function gatewayError(status: number, body: string): SttError | null {
  let code = "";
  try { const parsed = JSON.parse(body) as { error?: unknown }; if (typeof parsed.error === "string") code = parsed.error; } catch { }
  if (code === "contract_version_mismatch")
    return new SttError("route_down", true, status, `${VIA} ${status}: contract_version_mismatch: Foxden Admin is older than this Cape; deploy Admin`);
  const refusal = gatewayRefusal(status, code);
  return refusal ? new SttError(refusal, false, status, `${VIA} ${status}: ${code.replace(/[^\w.:-]/g, "").slice(0, 60)}`) : null;
}

function whisperAdapter(pieceMs: number | undefined, post: PostPiece): SttAdapter {
  async function piece(audio: Blob, request: SttRequest, offset: number): Promise<{ language: string | null; segments: SttSegment[]; model: string }> {
    const signal = request.signal ? AbortSignal.any([request.signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS);
    let response: PieceAnswer;
    try {
      response = await post(audio, request, signal);
    } catch (error) { throw sttTransportError(VIA, error); }
    const body = response.body;
    if (!response.ok) throw gatewayError(response.status, body) ?? sttStatusError(VIA, response.status, body);
    let parsed: { language?: unknown; segments?: unknown; model?: unknown };
    try { parsed = JSON.parse(body); } catch { throw sttStatusError(VIA, 502, "response was not JSON"); }
    return { language: typeof parsed.language === "string" ? parsed.language : null,
      segments: whisperSegments(Array.isArray(parsed.segments) ? parsed.segments as WhisperSegment[] : [], offset),
      model: typeof parsed.model === "string" && parsed.model ? parsed.model : UNSAID_MODEL };
  }
  return {
    async transcribe(request: SttRequest): Promise<SttResult> {
      // Pieces sized by bytes, so a 16 kHz lane fits the limit too, cut as slices of the file-backed lane: no decode,
      // nothing of it read on the engine's thread but the search windows.
      const header = await laneHeader(request.audio), dataAt = header.dataOffset;
      const read = async (from: number, to: number) => new Int16Array(await request.audio.slice(dataAt + from * 2, dataAt + to * 2).arrayBuffer());
      const bounds = await pieceBounds(header.frames, header.sampleRate, pieceMs ?? maxPieceMs(header.sampleRate), read);
      const segments: SttSegment[] = [];
      let language: string | null = null, model = UNSAID_MODEL;
      for (let i = 0; i + 1 < bounds.length; i++) {
        const audio = bounds.length === 2 ? request.audio
          : new Blob([wavHead(header.sampleRate, bounds[i + 1] - bounds[i]), request.audio.slice(dataAt + bounds[i] * 2, dataAt + bounds[i + 1] * 2)], { type: "audio/wav" });
        const got = await piece(audio, request, bounds[i] / header.sampleRate);
        // Recorded piece by piece: a later piece failing does not hide what the earlier ones used.
        await request.onAnswered?.(Math.round(((bounds[i + 1] - bounds[i]) / header.sampleRate) * 1000), got.model);
        language ??= got.language;
        model = got.model;
        segments.push(...got.segments);
      }
      return { language, segments, model };
    },
  };
}
