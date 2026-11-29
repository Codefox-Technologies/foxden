import { createHash, randomUUID } from "node:crypto";
import { Agent } from "undici";
import {
  AI_TRANSCRIBE_CONTRACT_VERSION,
  TRANSCRIBE_MAX_AUDIO_BYTES,
  TRANSCRIBE_META_HEADER,
  transcribeMetaJson,
  transcribeSignedBody,
} from "@codefox/shared/ai/core.ts";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { env, features } from "@/config/env";
import { hostIsSafe, type TranscriptResult } from "./transcript";
import { ssrfSafeAgent } from "@/common/outbound";
import { isNoModelCode } from "@/modules/llm/refusal";

/**
 * Self-hosted call transcription — our own STT over the call's audio recording,
 * instead of paying CloudTalk for a transcript. Downloads the audio (the "wav
 * link" CloudTalk sends) and has it transcribed by Codefox Admin's AI gateway
 * (`features.callTranscriptionRoute`), the one way AI runs in the suite:
 * `POST /api/llm/transcribe` as app `fennec`, signed with the feed secret
 * Fennec already uses for chat. The request names no model: Admin's routing
 * for `(fennec, transcribe)` chooses it (seeded to whisper-large-v3-turbo),
 * holds the vendor key and meters the call, and the answer says which model
 * heard it. A refusal from Admin is the result. Without Admin, calls are not
 * transcribed.
 *
 * Runs in the outbox worker (job `call.transcribe`), never on the call-logging
 * critical path. SSRF-guarded on the audio host exactly like the legacy
 * transcript fetch; the gateway itself is our configured, trusted host.
 */

// A long call's recording is big and CloudTalk may still be generating it on the
// first pub-link access, so first-byte can lag — 20s was too tight and aborted
// the download of real 13–24-min calls. 60s covers the slow-first-byte case (the
// body stream itself is bounded by undici's default body timeout).
const DOWNLOAD_TIMEOUT_MS = 60_000;
// The killer for long calls: a 24-minute recording's upload + Whisper inference
// does not return response headers inside 2 minutes, so every attempt aborted
// with "This operation was aborted" and the job died after 6 tries — leaving the
// call permanently transcript-less. 6 minutes covers the real cases (Groq's
// whisper-large-v3-turbo real-time factor is ~0.15, so a 24-min call ≈ 4 min incl.
// the upload); the hourly self-heal re-drives the rare straggler that a Groq-busy
// day still pushes past it, so this need not cover the absolute worst case. Kept
// moderate on purpose: the single worker processes a leased batch sequentially, so
// a longer ceiling would stall time-sensitive jobs (push/reminders) behind a slow
// transcription. The outbox renews this job's lease every 3 min, so the request
// keeps its lease throughout.
// ponytail: 6-min ceiling + self-heal. If transcribe volume ever contends with the
// shared worker batch, give transcription its own lease lane rather than growing it.
const STT_TIMEOUT_MS = 360_000; // transcription is slow; Whisper on a long call
// The STT POST runs on its OWN undici dispatcher because the global one defaults
// headersTimeout/bodyTimeout to 300 s — and since Groq returns response headers
// only AFTER the whole file is transcribed, that 300 s would abort a long
// transcription before our AbortController could, silently capping the ceiling
// below STT_TIMEOUT_MS. Matching both undici timeouts to STT_TIMEOUT_MS makes the
// value we set the value we actually get. (The download path stays on
// ssrfSafeAgent, where the 60 s AbortController is the binding limit.)
const sttDispatcher = new Agent({
  headersTimeout: STT_TIMEOUT_MS,
  bodyTimeout: STT_TIMEOUT_MS,
});
/** Codefox Admin's AI gateway: its origin and Fennec's feed secret there. No model — Admin routes the tier. */
export interface GatewaySttConfig {
  kind: "gateway";
  origin: string;
  secret: string;
  /** Basic-auth header for the audio download (CloudTalk recording URLs). */
  audioBasicAuth?: string;
}

export type SttConfig = GatewaySttConfig;

/** The path the gateway signs and serves. */
const GATEWAY_TRANSCRIBE_PATH = "/api/llm/transcribe";

/**
 * Where to transcribe, from env, or null when calls are not transcribed:
 * Codefox Admin's gateway, the only route there is.
 */
export function sttConfigFromEnv(): SttConfig | null {
  const route = features.callTranscriptionRoute();
  if (!route) return null;
  const e = env();
  const keyId = e.CLOUDTALK_API_KEY_ID;
  const secret = e.CLOUDTALK_API_SECRET;
  const audioBasicAuth =
    keyId && secret ? `Basic ${Buffer.from(`${keyId}:${secret}`).toString("base64")}` : undefined;
  return { kind: "gateway", origin: e.CODEFOX_AUTH_ORIGIN!, secret: e.CODEFOX_AUTH_FEED_SECRET!, audioBasicAuth };
}

/** True when a content-type is something we should NOT feed to the STT as audio. */
function looksLikeError(contentType: string): boolean {
  const ct = contentType.toLowerCase();
  return ct.includes("text/html") || ct.includes("application/json") || ct.startsWith("text/");
}

/** `cloudtalk.io` or a subdomain of it — never a look-alike that merely starts with it. */
function isCloudtalkHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === "cloudtalk.io" || host.endsWith(".cloudtalk.io");
}

interface Deps {
  fetchImpl?: typeof fetch;
  /** The call's owner (Fennec user id): Admin meters the transcription on that person. Nothing else about them leaves. */
  externalUserId?: string;
}

/**
 * Download the audio at `audioUrl` and transcribe it via `config`. Returns the
 * transcript text, or a skip/retry the worker interprets (skip = terminal,
 * retry = transient → the outbox retries). CloudTalk recording URLs may need the
 * account's API key as Basic auth, so an authless GET is retried with it on 401/403.
 */
export async function transcribeAudioUrl(
  audioUrl: string,
  config: SttConfig,
  deps: Deps = {},
): Promise<TranscriptResult> {
  const doFetch = deps.fetchImpl ?? fetch;

  let parsed: URL;
  try {
    parsed = new URL(audioUrl);
  } catch {
    return { status: "skip", reason: "invalid audio url" };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { status: "skip", reason: `unsupported protocol ${parsed.protocol}` };
  }
  if (!(await hostIsSafe(parsed.hostname))) {
    return { status: "skip", reason: `blocked host ${parsed.hostname}` };
  }

  // CloudTalk's key is CloudTalk's: it rides only to CloudTalk's own host (04 §5.2). Any other audio host — a
  // second provider's recording — that answers 401 is refused, never handed the credential on the retry.
  const authHeader = isCloudtalkHost(parsed.hostname) ? config.audioBasicAuth ?? null : null;

  const getAudio = async (withAuth: boolean): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    try {
      return await doFetch(audioUrl, {
        redirect: "manual",
        signal: controller.signal,
        headers: withAuth && authHeader ? { authorization: authHeader } : {},
        // Pin the connection to a validated public IP (closes the rebind window).
        // Ignored by an injected test fetch; honored by the real global fetch.
        dispatcher: ssrfSafeAgent,
      } as RequestInit);
    } finally {
      clearTimeout(timer);
    }
  };

  let audioRes: Response;
  try {
    audioRes = await getAudio(false);
    if ((audioRes.status === 401 || audioRes.status === 403) && authHeader) {
      audioRes = await getAudio(true);
    }
  } catch (err) {
    return { status: "retry", reason: err instanceof Error ? err.message : "audio fetch failed" };
  }

  if (audioRes.type === "opaqueredirect" || (audioRes.status >= 300 && audioRes.status < 400)) {
    return { status: "skip", reason: "audio redirect not followed" };
  }
  if (audioRes.status === 401 || audioRes.status === 403) {
    return { status: "skip", reason: `audio auth required (${audioRes.status})` };
  }
  // The recording is often not ready the instant the call-ended webhook fires —
  // CloudTalk finishes processing it a beat later, so an authless GET moments after
  // the call 404s. Treat not-found / too-early / rate-limited / timeout as TRANSIENT
  // and retry with backoff, instead of skipping the transcript permanently (that was
  // leaving connected calls stuck at "Transcript unavailable" forever).
  if (audioRes.status === 404 || audioRes.status === 408 || audioRes.status === 425 || audioRes.status === 429) {
    return { status: "retry", reason: `audio not ready yet (${audioRes.status})` };
  }
  if (audioRes.status >= 400 && audioRes.status < 500) {
    return { status: "skip", reason: `audio client error ${audioRes.status}` };
  }
  if (audioRes.status >= 500) return { status: "retry", reason: `audio server error ${audioRes.status}` };

  const audioType = audioRes.headers.get("content-type") ?? "";
  if (looksLikeError(audioType)) {
    return { status: "skip", reason: `not audio (content-type: ${audioType || "unknown"})` };
  }
  // Admin refuses past its own cap (25,000,000 bytes): a long call over it is skipped (logged) rather than failed.
  const maxBytes = TRANSCRIBE_MAX_AUDIO_BYTES;
  const declared = Number(audioRes.headers.get("content-length") ?? 0);
  if (declared > maxBytes) return { status: "skip", reason: `audio too large (${declared} bytes)` };

  const buf = await audioRes.arrayBuffer();
  if (buf.byteLength > maxBytes) {
    return { status: "skip", reason: `audio too large (${buf.byteLength} bytes)` };
  }
  if (buf.byteLength === 0) return { status: "skip", reason: "empty audio" };

  return transcribeViaGateway(config, buf, audioType, doFetch, deps.externalUserId);
}

/** The gateway's refusal code from its JSON body, code-shaped only (it never carries the audio, but be sure). */
function gatewayCode(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    return typeof parsed.error === "string" ? parsed.error.replace(/[^\w.:-]/g, "").slice(0, 64) : "";
  } catch {
    return "";
  }
}

/**
 * What a refusal from Codefox Admin means for the job: `retry` for what passes
 * on its own (a limit for the day, an outage, an Admin older than this
 * contract — fixed by deploying Admin), `skip` for what only an operator can
 * change (Fennec switched off or not known there, no key for the model Admin
 * routes Fennec to) or a verdict on the audio itself. The hourly backfill
 * re-drives a skipped call later, so a fixed refusal heals on its own.
 */
function gatewayRefusal(status: number, code: string): TranscriptResult {
  const why = `Foxden Admin ${status}${code ? `:${code}` : ""}`;
  if (code === "contract_version_mismatch") return { status: "retry", reason: `${why}. Admin is older than this Fennec; deploy Admin` };
  if (isNoModelCode(code)) {
    return { status: "skip", reason: `${why}. Admin holds no key for the model it routes Fennec's transcription to` };
  }
  if (status === 429 || status === 409 || status >= 500) return { status: "retry", reason: why };
  return { status: "skip", reason: why };
}

/**
 * The recording through Codefox Admin's `transcribe` tier: the audio as the
 * body, the metadata (no model) in the signed header, the signature over both.
 * Admin's answer is timed segments; Fennec keeps their text, as it kept
 * Whisper's `text`, and the model Admin says heard it.
 */
async function transcribeViaGateway(config: GatewaySttConfig, buf: ArrayBuffer, audioType: string,
  doFetch: typeof fetch, externalUserId: string | undefined): Promise<TranscriptResult> {
  const base = config.origin.replace(/\/+$/, "");
  const meta = transcribeMetaJson({
    v: AI_TRANSCRIBE_CONTRACT_VERSION,
    requestId: randomUUID(),
    ...(externalUserId ? { externalUserId } : {}),
  });
  const digest = createHash("sha256").update(new Uint8Array(buf)).digest("hex");
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signature = signBody(
    signedGatewayPayload(timestamp, "fennec", GATEWAY_TRANSCRIBE_PATH, transcribeSignedBody(meta, digest)),
    config.secret,
  );

  let res: Response;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), STT_TIMEOUT_MS);
    try {
      res = await doFetch(`${base}${GATEWAY_TRANSCRIBE_PATH}`, {
        method: "POST",
        headers: {
          // The recording's own type: Admin names the file the vendor reads by it.
          "content-type": audioType || "audio/wav",
          "x-codefox-app": "fennec",
          "x-codefox-timestamp": timestamp,
          "x-codefox-signature": signature,
          [TRANSCRIBE_META_HEADER]: meta,
        },
        body: buf,
        signal: controller.signal,
        dispatcher: sttDispatcher,
      } as RequestInit);
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return { status: "retry", reason: err instanceof Error ? err.message : "gateway request failed" };
  }

  const body = await res.text();
  if (!res.ok) return gatewayRefusal(res.status, gatewayCode(body));

  let parsed: { model?: unknown; segments?: unknown };
  try {
    parsed = JSON.parse(body) as typeof parsed;
  } catch {
    return { status: "retry", reason: "Foxden Admin answered off-contract (not JSON)" };
  }
  const segments = Array.isArray(parsed.segments) ? (parsed.segments as { text?: unknown }[]) : [];
  const text = segments
    .map((s) => (typeof s.text === "string" ? s.text.replace(/\s+/g, " ").trim() : ""))
    .filter(Boolean)
    .join(" ");
  if (!text) return { status: "skip", reason: "stt returned no text" };
  return { status: "ok", text, model: typeof parsed.model === "string" && parsed.model ? parsed.model : "unknown" };
}
