import { createHash, randomUUID } from "node:crypto";
import { AI_TRANSCRIBE_CONTRACT_VERSION, capVocabulary, TRANSCRIBE_META_HEADER, transcribeMetaJson, transcribeSignedBody,
  type AdminTranscribeRequest } from "@codefox/shared/ai/core.ts";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { gatewayRefusal } from "@/lib/ai/gateway";
import { laneHeader } from "./types";
import { SttError, sttStatusError, sttTransportError, type SttAdapter, type SttRequest, type SttResult, type SttSegment } from "./types";

/**
 * Transcripts through the Codefox Admin AI gateway (`POST /api/llm/transcribe`, as app `cape`), on Admin's key,
 * metered and priced by Admin piece by piece (product owner: "everything is done in Admin";:
 * "one LLM gateway only", so there is no own-key path). Two things Cape keeps that Fennec throws away: the timed segments (a
 * transcript is lines on the recording, not one blob of text), and `language=en` with `temperature=0` (every call is
 * English; a pinned language stops the model translating an accent it misreads).
 *
 * Like a summary, the request asks for a tier and names no model (contract v2): Admin's routing for Cape's
 * `transcribe` tier chooses one, and each answer says which model heard the piece — what the transcript records. It
 * carries the tenant's words to expect (Settings → AI), capped by `capVocabulary`, which Admin hands the model so a name
 * is spelled as written ("Codefox", not "Kodafox").
 *
 * Groq refuses a file over 25 MB — 26 minutes of 8 kHz 16-bit mono, 13 at 16 kHz. Cape splits the channel into pieces
 * under 24 MB (at most 20 minutes; `maxPieceMs`), each cut at its quietest 100 ms in the half-minute before the mark,
 * sends them in order and shifts each piece's times back onto the file. Groq bills at least 10 s per request, so the
 * last two pieces share what is left evenly: no request is ever a few seconds of tail (billed as 10 s, and too short
 * for Whisper to hear in context).
 */
/** Most Cape sends in one request, in bytes (Groq refuses a file over 25 MB; Cape stays under 24 MB, counted in decimal). */
export const MAX_REQUEST_BYTES = 24_000_000;

/** How long one request may be at `sampleRate` (16-bit mono), so it stays under the size limit. */
export function maxPieceMs(sampleRate: number): number {
  return Math.min(20 * 60_000, Math.floor(((MAX_REQUEST_BYTES - 1024) / (sampleRate * 2)) * 1000));
}

const TIMEOUT_MS = 290_000; // under Node fetch's own 300 s headers timeout
const PIECE_MS = 20 * 60_000, SEARCH_MS = 30_000, WINDOW_MS = 100;

interface WhisperSegment { start?: unknown; end?: unknown; text?: unknown; avg_logprob?: unknown; no_speech_prob?: unknown }
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Whisper's verbose segments, shifted by `offset` seconds. */
export function whisperSegments(segments: WhisperSegment[], offset = 0): SttSegment[] {
  return segments.filter(s => finite(s.start) && finite(s.end) && typeof s.text === "string" && s.text.trim())
    .map(s => ({ start: (s.start as number) + offset, end: (s.end as number) + offset, text: (s.text as string).replace(/\s+/g, " ").trim(),
      confidence: finite(s.avg_logprob) ? Math.min(1, Math.exp(s.avg_logprob)) : null, noSpeechProb: finite(s.no_speech_prob) ? s.no_speech_prob : null }));
}

/** Root-mean-square of `samples[from, to)`, whatever their scale (only compared with each other). */
function level(samples: ArrayLike<number>, from: number, to: number): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += samples[i] * samples[i];
  return to > from ? Math.sqrt(sum / (to - from)) : 0;
}

/**
 * Where to cut a long channel of `frames` samples: each cut at the quietest window in the 30 s before a piece mark
 * (never further back than half a piece; on a tie, nearest the mark). In samples. `read(from, to)` gives just those
 * samples — the search windows are all it ever reads, never the whole channel (review 7b I2). Once what is left fits
 * in two pieces, the mark is halfway (plus half the search, so the cut lands near the middle): the last piece is never
 * a short tail, and neither of the two is over a piece.
 */
export async function pieceBounds(frames: number, sampleRate: number, pieceMs: number,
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

/** The 44-byte header of a mono 16-bit WAV of `frames` samples. */
function wavHead(sampleRate: number, frames: number): Uint8Array<ArrayBuffer> {
  const h = Buffer.alloc(44), data = frames * 2;
  h.write("RIFF", 0); h.writeUInt32LE(36 + data, 4); h.write("WAVE", 8); h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22); h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(data, 40);
  return new Uint8Array(h);
}

/** What one piece's request came back with: its status and its body as text (a failure's body may be cut short). */
interface PieceAnswer { ok: boolean; status: number; body: string }

/** Sends one piece; the answer carries the verbose `language` and `segments`, and (through the gateway) the model that heard it. */
type PostPiece = (audio: Blob, request: SttRequest, signal: AbortSignal) => Promise<PieceAnswer>;

export const GATEWAY_TRANSCRIBE_PATH = "/api/llm/transcribe";

/**
 * Whisper through the Codefox Admin AI gateway, as app `cape`, signed with the access feed's secret like summaries
 * (`../llm.ts`). The piece is the body, as it is (file-backed, never base64'd); the metadata rides in a header and the
 * signature covers it and the piece's SHA-256, so a captured signature carries no other audio. One request id per
 * piece — one usage row (and one price) in Admin each. No vendor key is needed on this server. Signing reads the piece
 * once, streamed a chunk at a time, to hash it.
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

const VIA = "Codefox Admin";

/** What the transcript records when the gateway's answer does not say which model heard it — which its contract always does. */
export const UNSAID_MODEL = "unknown";

/**
 * A refusal from the Codefox Admin gateway itself — Cape switched off there, a ceiling reached, no key there, the
 * signature refused — as its own terminal code, never a retried "service unavailable". Admin refuses these before
 * calling the vendor, so nothing was billed. An Admin older than Cape's contract (`contract_version_mismatch`) is
 * retried as an outage: it is fixed by deploying Admin, which the retries wait for. Null for anything else (the
 * vendor's own failures, relayed).
 */
function gatewayError(status: number, body: string): SttError | null {
  let code = "";
  try { const parsed = JSON.parse(body) as { error?: unknown }; if (typeof parsed.error === "string") code = parsed.error; } catch { /* not Admin's JSON */ }
  if (code === "contract_version_mismatch")
    return new SttError("route_down", true, status, `${VIA} ${status}: contract_version_mismatch: Codefox Admin is older than this Cape; deploy Admin`);
  const refusal = gatewayRefusal(status, code);
  return refusal ? new SttError(refusal, false, status, `${VIA} ${status}: ${code.replace(/[^\w.:-]/g, "").slice(0, 60)}`) : null;
}

/**
 * The pieces, in order, through `post`; their segments shifted back onto the lane. Admin's own refusals are read as
 * themselves; an answer naming no model records `UNSAID_MODEL` (the gateway's always names one).
 */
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
      // The model Admin says heard it.
      model: typeof parsed.model === "string" && parsed.model ? parsed.model : UNSAID_MODEL };
  }
  return {
    async transcribe(request: SttRequest): Promise<SttResult> {
      // Pieces sized by bytes, so a 16 kHz lane fits the limit too (review 7b), cut as slices of the file-backed lane —
      // no decode, nothing of it read on the engine's thread but the search windows.
      const header = await laneHeader(request.audio), dataAt = header.dataOffset;
      const read = async (from: number, to: number) => new Int16Array(await request.audio.slice(dataAt + from * 2, dataAt + to * 2).arrayBuffer());
      const bounds = await pieceBounds(header.frames, header.sampleRate, pieceMs ?? maxPieceMs(header.sampleRate), read);
      const segments: SttSegment[] = [];
      let language: string | null = null, model = UNSAID_MODEL;
      for (let i = 0; i + 1 < bounds.length; i++) {
        const audio = bounds.length === 2 ? request.audio
          : new Blob([wavHead(header.sampleRate, bounds[i + 1] - bounds[i]), request.audio.slice(dataAt + bounds[i] * 2, dataAt + bounds[i + 1] * 2)], { type: "audio/wav" });
        const got = await piece(audio, request, bounds[i] / header.sampleRate);
        // Recorded piece by piece (review 7b): a later piece failing does not hide what the earlier ones used.
        await request.onAnswered?.(Math.round(((bounds[i + 1] - bounds[i]) / header.sampleRate) * 1000), got.model);
        language ??= got.language;
        model = got.model;
        segments.push(...got.segments);
      }
      return { language, segments, model };
    },
  };
}
