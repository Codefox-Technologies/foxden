import "server-only";
import { primaryBotServiceUrl } from "../bot/fleet";
import { botServiceSecret } from "../deployment";

/** Under the edge's 60 s, so the page gets this answer rather than the edge's. */
const TIMEOUT_MS = 50_000;
const RETRY_AFTER_SEC = 5;

export type UtteranceText =
  | { ok: true; text: string }
  /**
   * `busy`: not decoded, so worth sending again for as long as it takes. Otherwise this audio may be the
   * problem.
   */
  | { ok: false; busy: boolean; retryAfterSec: number };

/** Through the bot-service, the suite's one speech-to-text client. */
export async function transcribeUtterance(wav: ArrayBuffer): Promise<UtteranceText> {
  const origin = primaryBotServiceUrl();
  const secret = botServiceSecret();
  if (!origin) return { ok: false, busy: true, retryAfterSec: RETRY_AFTER_SEC };
  try {
    const res = await fetch(`${origin}/transcribe/live`, {
      method: "POST",
      headers: { "Content-Type": "audio/wav", ...(secret ? { "X-Bot-Secret": secret } : {}) },
      body: wav,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) {
      const { text } = (await res.json()) as { text?: unknown };
      return { ok: true, text: typeof text === "string" ? text.trim() : "" };
    }
    console.error(`[tab-capture] transcription answered ${res.status}`);
    return { ok: false, busy: res.status === 503, retryAfterSec: Number(res.headers.get("retry-after")) || RETRY_AFTER_SEC };
  } catch (err) {
    console.error("[tab-capture] transcription request failed:", err instanceof Error ? err.message : err);
    return { ok: false, busy: true, retryAfterSec: RETRY_AFTER_SEC };
  }
}
