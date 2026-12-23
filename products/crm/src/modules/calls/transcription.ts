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
 * Through Codefox Admin's AI gateway only: without Admin, calls are not transcribed. The request is signed
 * with the feed secret and names no model: Admin's routing chooses it, holds the vendor key and meters the
 * call. The audio host is SSRF-guarded.
 */

// CloudTalk may still be generating the recording on first access, so the first byte can lag.
const DOWNLOAD_TIMEOUT_MS = 60_000;
// A 24-minute call takes about 4 minutes to upload and transcribe. Kept moderate, because the single
// worker runs a leased batch in sequence and a longer limit would hold up reminders; the hourly backfill
// re-drives a straggler. The outbox renews the lease every 3 minutes. If volume grows, give transcription
// a lease lane of its own.
const STT_TIMEOUT_MS = 360_000; // transcription is slow; Whisper on a long call
// Its own dispatcher, because undici's headersTimeout and bodyTimeout default to 300 s and response
// headers arrive only after the whole file is transcribed, so the default would cut in before
// STT_TIMEOUT_MS. The download stays on ssrfSafeAgent.
const sttDispatcher = new Agent({
  headersTimeout: STT_TIMEOUT_MS,
  bodyTimeout: STT_TIMEOUT_MS,
});
/** No model: Admin routes the tier. */
interface GatewaySttConfig {
  kind: "gateway";
  origin: string;
  secret: string;
  /** For the audio download (CloudTalk recording URLs). */
  audioBasicAuth?: string;
}

type SttConfig = GatewaySttConfig;

/** The path is part of what is signed. */
const GATEWAY_TRANSCRIBE_PATH = "/api/llm/transcribe";

/** Null when calls are not transcribed. */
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

/** A content-type that must not be fed to the transcriber as audio. */
function looksLikeError(contentType: string): boolean {
  const ct = contentType.toLowerCase();
  return ct.includes("text/html") || ct.includes("application/json") || ct.startsWith("text/");
}

/** `cloudtalk.io` or a subdomain, never a look-alike that merely starts with it. */
function isCloudtalkHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === "cloudtalk.io" || host.endsWith(".cloudtalk.io");
}

interface Deps {
  fetchImpl?: typeof fetch;
  /** The call's owner, whom Admin meters the transcription on. Nothing else about them leaves. */
  externalUserId?: string;
}

/**
 * Skip is terminal, retry is transient and the outbox tries again. An authless GET is retried with the
 * CloudTalk key on 401/403.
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

  // CloudTalk's key goes only to CloudTalk's own host. Any other audio host that answers 401 is refused,
  // never handed the credential.
  const authHeader = isCloudtalkHost(parsed.hostname) ? config.audioBasicAuth ?? null : null;

  const getAudio = async (withAuth: boolean): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    try {
      return await doFetch(audioUrl, {
        redirect: "manual",
        signal: controller.signal,
        headers: withAuth && authHeader ? { authorization: authHeader } : {},
        // Pin the connection to a validated public IP, which closes the rebind window. An injected test fetch
        // ignores it.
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
  // The recording is often not ready when the webhook fires, so not found, too early, rate limited and
  // timeout are transient: retry, never skip.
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
  // Admin refuses past its own cap (25,000,000 bytes), so a larger recording is skipped and logged.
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

/** Code-shaped only. */
function gatewayCode(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    return typeof parsed.error === "string" ? parsed.error.replace(/[^\w.:-]/g, "").slice(0, 64) : "";
  } catch {
    return "";
  }
}

/**
 * `retry` for what passes on its own (a daily limit, an outage, an older Admin), `skip` for what only an
 * operator can change or a verdict on the audio itself. The hourly backfill re-drives a skipped call
 * later.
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
 * The audio is the body, the metadata is in the signed header, and the signature covers both. Of Admin's
 * timed segments Fennec keeps the text and the model that heard it.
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
          // Admin names the file the vendor reads by this type.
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
