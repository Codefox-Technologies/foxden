import { randomUUID } from "node:crypto";
import { AI_SPEAK_CONTRACT_VERSION, SPEAK_META_HEADER, type AdminSpeakRequest, type AdminSpeakResponseMeta, type AdminSpeakStatus } from "@codefox/shared/ai/core.ts";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import type { Env } from "@/lib/config/env";
import { parseWav } from "@/lib/recording/wav";
import { gatewayOn } from "@/lib/ai/gateway";
import { TTS_PIECE_MAX_CHARS, type TtsVoice, type VoiceAvailability, type VoiceUnavailableReason } from "./voices";
import { PHONE } from "@/lib/place-names";

/**
 * The Foxden Admin gateway or none; a vendor key left in `.env` is never read. A prompt is generated once, when an operator saves
 * it, and kept (`lib/prompts/audio.ts`), never per phone call.
 */
type TtsEnv = Partial<Pick<Env, "CODEFOX_AUTH_ORIGIN" | "CODEFOX_AUTH_FEED_SECRET">>;

const GATEWAY_SPEAK_PATH = "/api/llm/speak";
const GATEWAY_SPEAK_STATUS_PATH = "/api/llm/speak/status";
const TIMEOUT_MS = 60_000;

/** `code` is what `ai_error` stores, never a vendor body. */
export class TtsError extends Error {
  constructor(readonly code: VoiceUnavailableReason | "voice_unavailable" | "rate_limited" | "refused" | "failed", detail: string) { super(detail); }
}

interface SpokenPiece { audio: Buffer; model: string }

export interface TtsAdapter {
  /**
   * At most `TTS_PIECE_MAX_CHARS`. `externalUserId` is the Cape user who asked, for metering; it is never sent to the
   * vendor.
   */
  speakPiece(text: string, voice: TtsVoice, externalUserId?: string): Promise<SpokenPiece>;
}

function gatewayError(status: number, code: string): TtsError {
  if (code === "speech_not_configured") return new TtsError("gateway_has_no_speech_key", `Admin holds no key for the voice model it routes ${PHONE} to`);
  if (code === "voice_not_allowed") return new TtsError("voice_unavailable", `the model Admin routes ${PHONE}'s speech to has no such voice`);
  if (code === "contract_version_mismatch") return new TtsError("gateway_outdated", `Foxden Admin is older than this version of ${PHONE}`);
  if (code === "app_disabled") return new TtsError("gateway_app_disabled", code);
  if (code === "daily_call_limit_exceeded" || code === "monthly_spend_limit_exceeded") return new TtsError("gateway_limit_reached", code);
  if (code === "speech_budget_reserved") return new TtsError("speech_budget_reserved", code);
  if (code === "upstream_rate_limited" || status === 429) return new TtsError("rate_limited", code);
  if (status === 401 || code === "unknown_app" || code === "no_feed_secret") return new TtsError("gateway_refused", code);
  if (status >= 500) return new TtsError("gateway_unreachable", `gateway ${status} ${code}`.slice(0, 80));
  return new TtsError("refused", `gateway ${status} ${code}`.slice(0, 80));
}

async function readAudio(response: Response, vendor: string): Promise<Buffer> {
  const body = Buffer.from(await response.arrayBuffer());
  try { parseWav(body); } catch { throw new TtsError("failed", `${vendor} answered audio that is not a WAV`); }
  return body;
}

function signedHeaders(secret: string, path: string, raw: string): Record<string, string> {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  return { "content-type": "application/json", "x-codefox-app": "cape", "x-codefox-timestamp": timestamp,
    "x-codefox-signature": signBody(signedGatewayPayload(timestamp, "cape", path, raw), secret) };
}

function gatewayTtsAdapter(config: { origin: string; secret: string; fetchImpl?: typeof fetch }): TtsAdapter {
  const base = config.origin.replace(/\/+$/, ""), doFetch = config.fetchImpl ?? fetch;
  return {
    async speakPiece(text, voice, externalUserId) {
      // No model: Admin routes Cape's speak tier. `externalUserId` is attribution only: Admin meters the piece on that
      // person's org, and never forwards it.
      const raw = JSON.stringify({ v: AI_SPEAK_CONTRACT_VERSION, voice, input: text, requestId: randomUUID(),
        ...(externalUserId ? { externalUserId } : {}) } satisfies AdminSpeakRequest);
      let response: Response;
      try {
        response = await doFetch(`${base}${GATEWAY_SPEAK_PATH}`, { method: "POST", body: raw, headers: signedHeaders(config.secret, GATEWAY_SPEAK_PATH, raw),
          signal: AbortSignal.timeout(TIMEOUT_MS) });
      } catch { throw new TtsError("gateway_unreachable", "the gateway did not answer"); }
      if (!response.ok) {
        const code = await response.json().then((b: { error?: unknown }) => (typeof b?.error === "string" ? b.error : ""), () => "");
        throw gatewayError(response.status, code);
      }
      return { audio: await readAudio(response, "the gateway"), model: spokenBy(response) };
    },
  };
}

function spokenBy(response: Response): string {
  try {
    const meta = JSON.parse(response.headers.get(SPEAK_META_HEADER) ?? "") as Partial<AdminSpeakResponseMeta>;
    return typeof meta.model === "string" && meta.model ? meta.model : "unknown";
  } catch { return "unknown"; }
}

export function ttsAdapter(e: TtsEnv, opts: { fetchImpl?: typeof fetch } = {}): TtsAdapter | null {
  return gatewayOn(e) ? gatewayTtsAdapter({ origin: e.CODEFOX_AUTH_ORIGIN!, secret: e.CODEFOX_AUTH_FEED_SECRET!, fetchImpl: opts.fetchImpl }) : null;
}

const STATUS_TTL_MS = 30_000;
let cached: { key: string; at: number; value: VoiceAvailability } | null = null;

export async function voiceAvailability(e: TtsEnv, opts: { fetchImpl?: typeof fetch; fresh?: boolean } = {}): Promise<VoiceAvailability> {
  if (!gatewayOn(e)) return { available: false, reason: "ai_not_connected" };
  const key = `${e.CODEFOX_AUTH_ORIGIN}`;
  if (!opts.fresh && cached && cached.key === key && Date.now() - cached.at < STATUS_TTL_MS) return cached.value;
  const value = await gatewayStatus(e.CODEFOX_AUTH_ORIGIN!, e.CODEFOX_AUTH_FEED_SECRET!, opts.fetchImpl ?? fetch);
  cached = { key, at: Date.now(), value };
  return value;
}

export function forgetVoiceAvailability(): void { cached = null; }

async function gatewayStatus(origin: string, secret: string, doFetch: typeof fetch): Promise<VoiceAvailability> {
  const raw = JSON.stringify({ v: AI_SPEAK_CONTRACT_VERSION });
  let response: Response;
  try {
    response = await doFetch(`${origin.replace(/\/+$/, "")}${GATEWAY_SPEAK_STATUS_PATH}`, { method: "POST", body: raw,
      headers: signedHeaders(secret, GATEWAY_SPEAK_STATUS_PATH, raw), signal: AbortSignal.timeout(5_000) });
  } catch { return { available: false, reason: "gateway_unreachable" }; }
  if (!response.ok) {
    // An Admin from before /speak answers 404 here: it has no speech route, which is "no speech key" in effect.
    if (response.status === 404) return { available: false, reason: "gateway_has_no_speech_key" };
    const code = await response.json().then((b: { error?: unknown }) => (typeof b?.error === "string" ? b.error : ""), () => "");
    const reason = gatewayError(response.status, code).code;
    return { available: false, reason: reason === "refused" || reason === "rate_limited" || reason === "failed" || reason === "voice_unavailable"
      ? "gateway_unreachable" : reason };
  }
  const status = await response.json().catch(() => null) as AdminSpeakStatus | null;
  if (!status || typeof status.configured !== "boolean" || !status.limit) return { available: false, reason: "gateway_unreachable" };
  // An Admin from before speech routing names no route: it would refuse Cape's request, which names no model.
  const route = status.route;
  if (!route || typeof route.model !== "string" || !Array.isArray(route.voices)) return { available: false, reason: "gateway_outdated" };
  if (!route.configured) return { available: false, reason: "gateway_has_no_speech_key" };
  if (!status.limit.allowed) return { available: false, reason: status.limit.code === "app_disabled" ? "gateway_app_disabled"
    : status.limit.code === "speech_budget_reserved" ? "speech_budget_reserved" : "gateway_limit_reached" };
  const voices = route.voices.filter(v => typeof v?.id === "string" && v.id && typeof v.label === "string").map(v => ({ id: v.id, label: v.label }));
  return voices.length ? { available: true, model: route.model, voices } : { available: false, reason: "gateway_has_no_speech_key" };
}

/** Cut at sentence ends, then a comma, then a space, then anywhere. Whitespace is collapsed; nothing is dropped. */
function splitForSpeech(text: string, max = TTS_PIECE_MAX_CHARS): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const cut = (s: string): string[] => {
    if (s.length <= max) return [s];
    const window = s.slice(0, max + 1);
    const at = Math.max(window.lastIndexOf(", "), window.lastIndexOf("; ")) + 1 || window.lastIndexOf(" ");
    const split = at > 0 ? at : max;
    return [s.slice(0, split).trim(), ...cut(s.slice(split).trim())];
  };
  const sentences = clean.split(/(?<=[.!?])\s+/).flatMap(cut);
  const pieces: string[] = [];
  for (const s of sentences) {
    const last = pieces.at(-1);
    if (last !== undefined && last.length + 1 + s.length <= max) pieces[pieces.length - 1] = `${last} ${s}`;
    else pieces.push(s);
  }
  return pieces;
}

function joinWavs(parts: Buffer[]): Buffer {
  if (!parts.length) throw new TtsError("failed", "no audio");
  const infos = parts.map(p => parseWav(p));
  const first = infos[0];
  if (infos.some(i => i.sampleRate !== first.sampleRate || i.channels !== first.channels || i.bitsPerSample !== first.bitsPerSample))
    throw new TtsError("failed", "audio pieces differ in format");
  const data = Buffer.concat(parts.map((p, i) => p.subarray(infos[i].dataOffset, infos[i].dataOffset + infos[i].dataBytes)));
  const header = Buffer.alloc(44);
  const blockAlign = first.channels * (first.bitsPerSample / 8);
  header.write("RIFF", 0, "ascii"); header.writeUInt32LE(36 + data.length, 4); header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii"); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(first.channels, 22);
  header.writeUInt32LE(first.sampleRate, 24); header.writeUInt32LE(first.sampleRate * blockAlign, 28); header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(first.bitsPerSample, 34); header.write("data", 36, "ascii"); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

export async function synthesize(adapter: TtsAdapter, text: string, voice: TtsVoice, externalUserId?: string): Promise<{ wav: Buffer; model: string }> {
  const pieces = splitForSpeech(text);
  const audio: Buffer[] = [];
  let model = "unknown";
  for (const piece of pieces) {
    const spoken = await adapter.speakPiece(piece, voice, externalUserId);
    audio.push(spoken.audio);
    model = spoken.model;
  }
  return { wav: joinWavs(audio), model };
}
