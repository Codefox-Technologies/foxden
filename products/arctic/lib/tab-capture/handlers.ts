import "server-only";
import { newId, newTabBotId } from "../ids";
import { after, NextResponse } from "next/server";
import { isVisibility } from "@codefox/shared/access";
import { recordActivity } from "../activity";
import { primaryBotServiceUrl } from "../bot/fleet";
import type { SessionCtx } from "../auth";
import {
  appendTranscriptSegment,
  claimFinishByBotId,
  closeLostTabCapture,
  getTabCaptureRow,
  listLostTabCaptures,
  listTranscriptWindow,
  listUnfinishedTabCaptures,
  reviveLostTabCapture,
  settleTabCapture,
  touchTabCapture,
  upsertMeeting,
  type TabCaptureRow,
} from "../db";
import { enqueueEnhance } from "../enhance-queue";
import { runCorrections, settleNotes } from "../import/queue";
import { publish } from "../live";
import { getOrgSettings } from "../org-settings";
import { playgroundOn } from "../playground";
import { getUserByEmail } from "../tenancy";
import { isActive, normalizeSegmentEnd, type Meeting, type MeetingVisibility, type TranscriptSegment } from "../types";
import { autoTitleByBotId } from "../webhook-handlers";
import {
  TAB_AUDIO_MAX_BYTES,
  TAB_LOST_AFTER_MS,
  TAB_MAX_LINE_CHARS,
  TAB_MAX_SEC,
  type StartTabCaptureRequest,
  type StartTabCaptureResponse,
  type TabAudioParams,
  type TabBeatRequest,
  type TabCaptureResponse,
} from "./contract";
import { isEcho } from "./echo";
import { transcribeUtterance } from "./transcribe";
import { TAB_NO_SERVICE, TAB_NOTHING_HEARD, TAB_PLAYGROUND } from "./words";
import { TAB_MIC_SPEAKER_ID, TAB_OTHERS_LABEL, TAB_OTHERS_SPEAKER_ID } from "./speakers";

/**
 * A tab meeting takes the bot's path with no bot: `source: "tab"`, a made-up `tab_` bot id and no `botOrigin`.
 * The bot-service is asked to transcribe and never for a bot.
 */

const LATE_MS = 24 * 3600_000;
/** For a meeting whose own end-of-meeting work never started. */
const UNFINISHED_AFTER_MS = 5 * 60_000;
const TITLE_MAX = 300;
const SEGMENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** For an utterance sent twice and for an echo. */
const RECENT_LINES = 20;
const UNTITLED = "Untitled meeting";

/** The sweep runs outside a request, where there is no `after()`: run it now. */
type Defer = (fn: () => Promise<void>) => void | Promise<void>;
const now: Defer = (fn) => fn();

type TabRef = Pick<Meeting, "id" | "orgId" | "botId">;

const json = (body: unknown, status = 200) => NextResponse.json(body, { status });
const refusal = (message: string, status: number) => NextResponse.json({ error: message }, { status });

export async function startTabCapture(ctx: SessionCtx, req: Request): Promise<Response> {
  // The playground cannot bound how much audio one person sends.
  if (playgroundOn()) return refusal(TAB_PLAYGROUND, 403);
  if (!primaryBotServiceUrl()) return refusal(TAB_NO_SERVICE, 503);
  const body = ((await req.json().catch(() => null)) ?? {}) as StartTabCaptureRequest;
  if (typeof body !== "object" || Array.isArray(body)) return refusal("Bad request", 400);
  if (body.title !== undefined && typeof body.title !== "string") return refusal("title must be text", 400);
  if (body.visibility !== undefined && !isVisibility(body.visibility)) return refusal("visibility is not one of the sharing levels", 400);

  const visibility: MeetingVisibility | undefined = body.visibility;
  const title = body.title?.trim().slice(0, TITLE_MAX) || UNTITLED;
  const at = new Date().toISOString();
  const meeting: Meeting = {
    id: newId("m"),
    orgId: ctx.orgId,
    createdBy: ctx.userId,
    visibility: visibility ?? (await getOrgSettings(ctx.orgId)).defaultSharing,
    // The org's default is not a person's choice, so record it as auto (as dispatchMeeting does).
    visibilitySource: visibility ? "manual" : "auto",
    source: "tab",
    title,
    platform: "unknown",
    // Never a join link: a tab meeting cannot be sent a bot.
    meetingUrl: "",
    botId: newTabBotId(),
    botOrigin: null,
    startedAt: at,
    inCallAt: at,
    durationSec: 0,
    status: "in_call",
    participants: [],
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [],
    tabCapture: { lastSeenAt: at },
  };
  await upsertMeeting(meeting);
  await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "meeting.tab_started", subjectType: "meeting", subjectId: meeting.id });
  publish(ctx.orgId, { topic: "meetings" });
  return json({ meeting } satisfies StartTabCaptureResponse);
}

async function micName(ctx: SessionCtx): Promise<string> {
  if (ctx.userId === "system") return "Me";
  const name = (await getUserByEmail(ctx.email).catch(() => null))?.name?.trim();
  return name || ctx.email.split("@")[0] || "Me";
}

/** Anyone but the person who started it gets the answer for a meeting that does not exist. */
async function ownRow(ctx: SessionCtx, id: string): Promise<TabCaptureRow | null> {
  const row = await getTabCaptureRow(id);
  return row && row.createdBy === ctx.userId && row.orgId === ctx.orgId ? row : null;
}

const isSeconds = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
/** Nothing said now belongs to a meeting that settled without it. */
const closed = (row: TabCaptureRow) =>
  !isActive(row.status) && (!row.endedBy || Date.parse(row.lastSeenAt) < Date.now() - LATE_MS);
const answer = (ended: boolean) => json({ ended } satisfies TabCaptureResponse);

/** The query as the page sends it (`tabAudioQuery`), or null when it is malformed. */
function parseAudioParams(url: string): TabAudioParams | null {
  const q = new URL(url).searchParams;
  const id = q.get("id") ?? "";
  const channel = q.get("channel");
  const [t, tEnd, elapsedSec] = ["t", "tEnd", "elapsedSec"].map((k) => Number(q.get(k) || NaN));
  if (!SEGMENT_ID.test(id) || (channel !== "tab" && channel !== "mic")) return null;
  if (!isSeconds(t) || !isSeconds(tEnd) || !isSeconds(elapsedSec) || t > TAB_MAX_SEC + 600 || tEnd < t) return null;
  return { id, channel, t, tEnd, elapsedSec };
}

/** Only the words are kept. The audio never touches the app's disk. */
export async function receiveTabAudio(ctx: SessionCtx, req: Request, id: string, defer: Defer = after): Promise<Response> {
  const row = await ownRow(ctx, id);
  if (!row?.botId) return refusal("Not found", 404);
  const p = parseAudioParams(req.url);
  if (!p) return refusal("Bad request", 400);
  if (Number(req.headers.get("content-length")) > TAB_AUDIO_MAX_BYTES) return refusal("That is too much audio at once", 413);
  if (closed(row)) return answer(true);
  const wav = await req.arrayBuffer();
  if (wav.byteLength === 0) return refusal("No audio", 400);
  if (wav.byteLength > TAB_AUDIO_MAX_BYTES) return refusal("That is too much audio at once", 413);

  // Before the wait: a busy speech-to-text server must not make a page look lost.
  if (isActive(row.status)) await touchTabCapture(id, p.elapsedSec);
  const recent = await listTranscriptWindow(id, Number.MAX_SAFE_INTEGER, RECENT_LINES);
  // Sent again because the answer was lost: it is already stored.
  if (!recent.some((s) => s.id === p.id)) {
    const heard = await transcribeUtterance(wav);
    if (!heard.ok) {
      return NextResponse.json(
        { error: "Speech-to-text is busy" },
        { status: heard.busy ? 503 : 502, headers: { "Retry-After": String(heard.retryAfterSec) } },
      );
    }
    const said = recent
      .filter((s) => s.speakerId === TAB_OTHERS_SPEAKER_ID)
      .map((s) => ({ start: s.t, end: s.tEnd ?? s.t, text: s.text }));
    const echo = p.channel === "mic" && isEcho({ start: p.t, end: p.tEnd, text: heard.text }, said);
    if (heard.text && !echo) await storeLine(ctx, row, row.botId, p, heard.text, defer);
  }

  // It may have ended while the words were being worked out.
  const status = (await getTabCaptureRow(id))?.status;
  if (!status || !isActive(status)) return answer(true);
  if (p.elapsedSec <= TAB_MAX_SEC) return answer(false);
  await finishTabCapture(row, "person", defer);
  return answer(true);
}

async function storeLine(ctx: SessionCtx, row: TabCaptureRow, botId: string, p: TabAudioParams, text: string, defer: Defer): Promise<void> {
  const tEnd = normalizeSegmentEnd(p.t, p.tEnd);
  const seg: TranscriptSegment = {
    id: p.id,
    t: p.t,
    ...(tEnd !== undefined ? { tEnd } : {}),
    speakerId: p.channel === "mic" ? TAB_MIC_SPEAKER_ID : TAB_OTHERS_SPEAKER_ID,
    speaker: p.channel === "mic" ? await micName(ctx) : TAB_OTHERS_LABEL,
    text: text.slice(0, TAB_MAX_LINE_CHARS),
    source: "stt_tab",
  };
  if (!(await appendTranscriptSegment(botId, seg))) return;
  if (row.orgId) publish(row.orgId, { topic: "transcript", id: row.id });
  // A meeting that ended lost with nothing heard is heard after all.
  if (!isActive(row.status) && row.endedBy === "lost") await reviveLostTabCapture(row.id);
}

export async function receiveTabBeat(ctx: SessionCtx, req: Request, id: string, defer: Defer = after): Promise<Response> {
  const row = await ownRow(ctx, id);
  if (!row) return refusal("Not found", 404);
  const body = (await req.json().catch(() => null)) as TabBeatRequest | null;
  if (!body || !isSeconds(body.elapsedSec)) return refusal("elapsedSec must be a number of seconds", 400);
  if (closed(row)) return answer(true);

  if (!isActive(row.status)) {
    // The page was offline past the sweep and has now sent the rest: write the notes again once, to cover it.
    if (body.done === true && (await closeLostTabCapture(id))) {
      await defer(async () => {
        if (!(await finishWork(row))) await enqueueEnhance(id);
      });
    }
    return answer(true);
  }
  await touchTabCapture(id, body.elapsedSec);
  if (body.done !== true && body.elapsedSec <= TAB_MAX_SEC) return answer(false);
  await finishTabCapture(row, "person", defer);
  return answer(true);
}

/**
 * `done` when anything was heard, else `failed`. The update is atomic, so the Stop button, the page's own end
 * and the sweep never both start its notes; ending it again answers null.
 */
export async function finishTabCapture(meeting: TabRef, endedBy: "person" | "lost", defer: Defer = after): Promise<"done" | "failed" | null> {
  const status = await settleTabCapture(meeting.id, endedBy, TAB_NOTHING_HEARD);
  if (!status) return null;
  if (meeting.orgId) publish(meeting.orgId, { topic: "meeting", id: meeting.id });
  // It is no notetaker failing, so nobody is told.
  if (status === "done") await defer(() => finishWork(meeting).then(() => undefined));
  return status;
}

/**
 * The webhook's "done" steps (app/api/webhooks/bot/route.ts), in its order, claimed once per meeting. False
 * when another caller has it, or the meeting is not done.
 */
async function finishWork(meeting: TabRef): Promise<boolean> {
  const botId = meeting.botId;
  if (!botId || !(await claimFinishByBotId(botId))) return false;
  // A title failure must not cost the meeting its notes.
  await autoTitleByBotId(botId).catch((err) =>
    console.warn(`[tab-capture] meeting=${meeting.id}: title failed: ${err instanceof Error ? err.message : String(err)}`),
  );
  if (meeting.orgId) publish(meeting.orgId, { topic: "meeting", id: meeting.id });
  await runCorrections(meeting.id);
  await settleNotes(meeting.id);
  return true;
}

/**
 * Ends meetings whose page has been silent for TAB_LOST_AFTER_MS, and takes over the end-of-meeting work the
 * server went down before starting.
 */
export async function reconcileLostTabCaptures(): Promise<number> {
  const lost = await listLostTabCaptures(new Date(Date.now() - TAB_LOST_AFTER_MS).toISOString());
  let ended = 0;
  for (const row of lost) {
    if (await finishTabCapture(row, "lost", now)) ended++;
  }
  for (const row of await listUnfinishedTabCaptures(new Date(Date.now() - UNFINISHED_AFTER_MS).toISOString())) {
    await finishWork(row);
  }
  return ended;
}
