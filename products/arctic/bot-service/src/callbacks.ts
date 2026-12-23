import { createHmac } from "node:crypto";
import { config } from "./config.js";
import { callbackAllowed } from "./fleetTenants.js";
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
 * Each body is HMAC-SHA256 signed with BOT_SERVICE_SECRET in `x-bot-signature`, matching verifyHmac() in the
 * app. A callback resolves once it is queued in outbox.ts and never rejects; delivery is in order, with
 * retries. `flush` waits for the queue at the end of the meeting.
 */
export function makeCallbacks(
  callbackUrl: string,
  botId: string,
  secret: string = config.secret,
  /** A tenant's bot: the one host it may call, checked before every send, with no redirect followed. */
  callbackHost?: string,
): WorkerCallbacks {
  // `secret` is the key of the app that started the bot, so only that app can verify it.
  async function attempt(raw: string): Promise<number> {
    if (callbackHost !== undefined && !callbackAllowed(callbackUrl, callbackHost)) {
      console.warn(`[${botId}] callback refused: not this tenant's own app`);
      return 403; // Dropped by the outbox, never sent.
    }
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (secret) {
      headers["x-bot-signature"] = createHmac("sha256", secret).update(raw).digest("hex");
    }
    try {
      // A hung app must cost a retry, not stall the queue.
      const resp = await fetch(callbackUrl, {
        method: "POST",
        headers,
        body: raw,
        signal: AbortSignal.timeout(10_000),
        ...(callbackHost !== undefined ? { redirect: "manual" as const } : {}),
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

  // The usage report waits for the terminal status: the outbox is one ordered queue, and a report ahead of
  // "done" would hold it back through all its retries.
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
    // Prefixed with the bot: after a rejoin the new bot numbers its chunks from c0 again, and the app would drop
    // its first lines as repeats.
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
      // No terminal status came (a join cancelled early), but the meeting still cost what it cost.
      releaseUsage();
      outbox.close();
      await outbox.drain(ms);
      return outbox.stats();
    },
  };
}

/**
 * Needs the app's reply, so it is one request, never retried: a late answer has missed its moment. The app
 * reads its own stored transcript, so none is sent. The time limit is longer because an LLM answers.
 */
export interface ChatReply {
  reply: string;
  action?: string;
}

export async function requestChatReply(
  callbackUrl: string,
  botId: string,
  command: string,
  arg: string,
  secret: string = config.secret,
  callbackHost?: string
): Promise<ChatReply | null> {
  if (callbackHost !== undefined && !callbackAllowed(callbackUrl, callbackHost)) {
    console.warn(`[${botId}] chat_command refused: not this tenant's own app`);
    return null;
  }
  const raw = JSON.stringify({ type: "chat_command", botId, command, arg });
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (secret) {
    headers["x-bot-signature"] = createHmac("sha256", secret).update(raw).digest("hex");
  }
  try {
    const resp = await fetch(callbackUrl, {
      method: "POST",
      headers,
      body: raw,
      signal: AbortSignal.timeout(15_000),
      ...(callbackHost !== undefined ? { redirect: "manual" as const } : {}),
    });
    if (!resp.ok) {
      console.warn(`[${botId}] chat_command ${resp.status}: ${await resp.text().catch(() => "")}`);
      return null;
    }
    const json = (await resp.json()) as { reply?: string; action?: string };
    const reply = json.reply?.trim() || "";
    // An action with no words is still an answer.
    if (!reply && !json.action) return null;
    return { reply, action: json.action };
  } catch (err) {
    console.warn(`[${botId}] chat_command failed:`, err instanceof Error ? err.message : err);
    return null;
  }
}
