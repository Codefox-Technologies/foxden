import { createHmac } from "node:crypto";
import { config } from "./config.js";
import { createOutbox } from "./outbox.js";
import type { BotFailureCode } from "./worker/failureCode.js";
import type { UsageSummary } from "./worker/usage.js";
import {
  TERMINAL_STATUSES,
  type ChatMessageInfo,
  type ParticipantsInfo,
  type RecordingInfo,
  type StatusDetails,
  type TranscriptSegment,
  type WorkerCallbacks,
  type WorkerStatus,
} from "./types.js";

/**
 * Build the status/transcript callbacks a worker uses to report back to the app.
 * Each POST body is HMAC-SHA256 signed (hex) with BOT_SERVICE_SECRET in the
 * `x-bot-signature` header, matching verifyHmac() on the app side.
 *
 * Every event goes through this bot's outbox (outbox.ts): a callback resolves
 * once it is queued, never rejects, and is delivered in order with retries.
 * So the worker's `emitFailures` counters (merge.ts, lane.ts) count nothing
 * here; they stay as the guard for a callback that does reject. `flush` is
 * the end of the meeting: it waits for the queue, then leaves whatever is
 * still undelivered to the outbox's give-up.
 */
export function makeCallbacks(callbackUrl: string, botId: string): WorkerCallbacks {
  // One attempt. The signature is a pure function of the body, so a retry
  // sends the same bytes under the same signature.
  async function attempt(raw: string): Promise<number> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (config.secret) {
      headers["x-bot-signature"] = createHmac("sha256", config.secret).update(raw).digest("hex");
    }
    try {
      // Bound each attempt: a hung app must cost a retry, not stall the queue.
      const resp = await fetch(callbackUrl, {
        method: "POST",
        headers,
        body: raw,
        signal: AbortSignal.timeout(10_000),
      });
      if (!resp.ok) {
        console.warn(`[${botId}] callback ${resp.status}: ${await resp.text().catch(() => "")}`);
      }
      return resp.status;
    } catch (err) {
      console.warn(`[${botId}] callback failed:`, err instanceof Error ? err.message : err);
      throw err;
    }
  }

  const outbox = createOutbox({ send: attempt });
  const post = async (body: unknown, keep = false): Promise<void> => {
    outbox.push(JSON.stringify(body), keep);
  };

  // What the terminal status will carry (detail), and the usage report that
  // waits for it (usage). The outbox is one queue in order, so a report
  // queued ahead of "done" would hold "done" through all of its retries.
  // Released by the terminal status, or by flush when none came.
  let details: StatusDetails = {};
  let usage: UsageSummary | null = null;
  let usageReleased = false;
  const releaseUsage = (): void => {
    usageReleased = true;
    if (usage) void post({ type: "usage", botId, usage });
    usage = null;
  };

  return {
    status: async (status: WorkerStatus, reason?: string, code?: BotFailureCode) => {
      const terminal = TERMINAL_STATUSES.has(status);
      await post(
        {
          type: "status",
          botId,
          status,
          ...(reason ? { reason } : {}),
          ...(code ? { code } : {}),
          ...(terminal ? details : {}),
        },
        true,
      );
      if (terminal) releaseUsage();
    },
    detail: (more: StatusDetails) => {
      details = { ...details, ...more };
    },
    usage: (summary: UsageSummary) => {
      usage = summary;
      if (usageReleased) releaseUsage();
    },
    // Prefixed with the bot: a rejoin's fresh bot numbers its chunks from c0
    // again, and the app keys lines by (meeting, id), so a bare id would drop
    // the new bot's first lines as redeliveries of the old bot's. Opaque to
    // the app, which never parses it.
    transcript: (segment: TranscriptSegment) =>
      post({
        type: "transcript",
        botId,
        segment: segment.id ? { ...segment, id: `${botId}:${segment.id}` } : segment,
      }),
    chat: (message: ChatMessageInfo) => post({ type: "chat", botId, message }),
    recording: (info: RecordingInfo) => post({ type: "recording", botId, recording: info }),
    participants: (info: ParticipantsInfo) =>
      post({ type: "participants", botId, present: info.present, capturedAt: info.capturedAt }),
    notice: (delivered: boolean) => post({ type: "notice", botId, delivered }),
    flush: async (ms: number) => {
      // No terminal status came (a join cancelled before it reported one):
      // the meeting still cost what it cost, and a report that arrives after
      // this goes straight out.
      releaseUsage();
      outbox.close();
      await outbox.drain(ms);
      return outbox.stats();
    },
  };
}

/**
 * Ask the app to answer an in-meeting Arctic chat command. Unlike the queued
 * callbacks above, this needs the app's reply text back, so it reads the
 * response body, and it is one request that is never retried: an answer that
 * arrives after the outbox's backoff has missed the moment someone asked for
 * it. The app looks up the meeting's own stored transcript
 * server-side; the worker doesn't keep or send a copy. Bounded well past the
 * other callbacks' 10s, since this round-trips through an LLM call.
 */
export interface ChatReply {
  reply: string;
  /** Only set on the free-form "agent" path — a verb for the worker to run. */
  action?: string;
}

export async function requestChatReply(
  callbackUrl: string,
  botId: string,
  command: string,
  arg: string
): Promise<ChatReply | null> {
  const raw = JSON.stringify({ type: "chat_command", botId, command, arg });
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (config.secret) {
    headers["x-bot-signature"] = createHmac("sha256", config.secret).update(raw).digest("hex");
  }
  try {
    const resp = await fetch(callbackUrl, {
      method: "POST",
      headers,
      body: raw,
      signal: AbortSignal.timeout(15_000),
    });
    if (!resp.ok) {
      console.warn(`[${botId}] chat_command ${resp.status}: ${await resp.text().catch(() => "")}`);
      return null;
    }
    const json = (await resp.json()) as { reply?: string; action?: string };
    const reply = json.reply?.trim() || "";
    // An action with no words is still an answer (the worker speaks for it).
    if (!reply && !json.action) return null;
    return { reply, action: json.action };
  } catch (err) {
    console.warn(`[${botId}] chat_command failed:`, err instanceof Error ? err.message : err);
    return null;
  }
}
