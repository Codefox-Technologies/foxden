import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { getDb } from "./db";
import { isAdminEmail } from "./tenancy";
import { ACTIVE_STATUSES } from "./types";
import {
  PLAYGROUND_BOTS_PER_PERSON,
  PLAYGROUND_INSTALL_REFUSAL,
  playgroundOn,
  requirePlaygroundSettings,
} from "./playground";

/**
 * The playground's guardrails that need the database or the request
 * (lib/playground.ts is the env half). Each is a no-op, touching nothing,
 * while `PLAYGROUND_MODE` is not `on`.
 *
 * A playground workspace is one person (invitations are refused), so "per
 * person" is counted per workspace: the meeting's `org_id`.
 */

/**
 * Null when this caller may use a control that reaches past their own
 * workspace (install configuration, updates, the fleet's health, the
 * notetaker's accounts), else the refusal to show them.
 *
 * Off the playground: always null, so every existing admin check stands
 * exactly as it was. On it: only the deployment's own operators, the
 * addresses in `ADMIN_EMAILS` (the same rule `lib/bot-operator.ts` applies on
 * a box several organizations share). Every playground user administers a
 * workspace; none of them administers the box.
 */
export function installWideRefusal(who: { email?: string | null }): string | null {
  if (!playgroundOn()) return null;
  return who.email && isAdminEmail(who.email) ? null : PLAYGROUND_INSTALL_REFUSAL;
}

export class PlaygroundBotLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlaygroundBotLimitError";
  }
}

/** The refusal, naming the meeting the person's notetaker is already in. */
export function playgroundBotLimitMessage(title: string | null): string {
  const where = title ? ` "${title}"` : " another meeting";
  return (
    `Your playground notetaker is already in${where}. The playground runs one notetaker per person at a time: ` +
    "stop that one, or wait for it to leave, then send it again."
  );
}

/**
 * How long a dispatch that just succeeded still counts after `createBot`
 * returns: its caller writes the meeting row a moment later, and until it does
 * the database cannot see the bot.
 */
const SETTLE_MS = 15_000;

interface InFlight {
  meetingId: string;
  /** Pending while the dispatch runs; then until this time. */
  until: number | null;
}

// globalThis so route bundles share one map (the lib/enhance-queue.ts pattern).
// One app process serves the playground, which is what makes this enough.
const globalForPlayground = globalThis as unknown as { __playgroundDispatches?: Map<string, InFlight> };
function inFlight(): Map<string, InFlight> {
  return (globalForPlayground.__playgroundDispatches ??= new Map());
}

export interface PlaygroundBotSlot {
  /** Call once the dispatch is decided: `true` when a bot was accepted. */
  settle(dispatched: boolean): void;
}

/**
 * Take the person's one notetaker slot for this meeting, or throw
 * {@link PlaygroundBotLimitError}. Null off the playground.
 *
 * Every dispatch (the web's Send bot, a retry, the calendar's auto-join, an
 * in-call rejoin and the MCP tools) funnels through `createBot`, which calls
 * this first. A rejoin of the SAME meeting is not a second notetaker: its old
 * bot is on its way out. A row whose bot was sent longer ago than the cap plus
 * its drain cannot still hold a live bot (the bot-service ends it at the cap),
 * so a callback that never landed does not lock anybody out for hours.
 *
 * The in-process marker is set before the database is asked, with no await in
 * between, so two dispatches racing for one person cannot both pass.
 */
export async function claimPlaygroundBotSlot(
  orgId: string | null | undefined,
  meetingId: string,
  now = Date.now(),
): Promise<PlaygroundBotSlot | null> {
  if (!playgroundOn()) return null;
  const settings = requirePlaygroundSettings();
  if (!orgId) throw new PlaygroundBotLimitError("This meeting has no workspace, so the playground cannot send a notetaker to it.");

  const flights = inFlight();
  const held = flights.get(orgId);
  if (held && held.meetingId !== meetingId && (held.until === null || held.until > now)) {
    throw new PlaygroundBotLimitError(playgroundBotLimitMessage(null));
  }
  const mine: InFlight = { meetingId, until: null };
  flights.set(orgId, mine);
  const release = () => {
    if (flights.get(orgId) === mine) flights.delete(orgId);
  };

  try {
    const db = getDb();
    if (db) {
      const since = new Date(now - (settings.maxMeetingMinutes + 15) * 60_000).toISOString();
      const rows = await db<{ title: string | null }[]>`
        select data->>'title' as title from meetings
         where org_id = ${orgId}
           and id <> ${meetingId}
           and status in ${db([...ACTIVE_STATUSES])}
           and bot_id is not null and bot_id not like 'pending:%'
           and coalesce(data->>'botDispatchedAt', started_at) > ${since}
         order by started_at desc
         limit ${PLAYGROUND_BOTS_PER_PERSON}`;
      if (rows.length >= PLAYGROUND_BOTS_PER_PERSON) {
        throw new PlaygroundBotLimitError(playgroundBotLimitMessage(rows[0]?.title ?? null));
      }
    }
  } catch (err) {
    release();
    throw err;
  }

  return {
    settle(dispatched) {
      if (!dispatched) return release();
      mine.until = Date.now() + SETTLE_MS;
    },
  };
}

/** How long one notetaker may stay in a call here, in seconds, or undefined off the playground. */
export function playgroundMaxMeetingSec(): number | undefined {
  return playgroundOn() ? requirePlaygroundSettings().maxMeetingMinutes * 60 : undefined;
}

/**
 * Whose allowance a model call is charged to: the workspace the work is for.
 * Bound around each piece of work that calls a model (the Ask route, the
 * enhancement job, the bot's in-call replies, the meeting title), so the one
 * seam every call goes through (`completeText` and the Ask stream in
 * lib/anthropic.ts) can count without every prompt builder carrying an org.
 */
const aiPrincipal = new AsyncLocalStorage<{ orgId: string | null; userId: string | null }>();

/**
 * `userId` is the Arctic user the work is for (the asker, the meeting's owner), or absent when there is nobody. It
 * is not charged here: `completeText` sends it to Admin's gateway as `externalUserId`, which meters the call on that
 * person (`app_identities`). Nothing else about them leaves.
 */
export function withAiPrincipal<T>(
  orgId: string | null | undefined,
  fn: () => Promise<T>,
  userId?: string | null,
): Promise<T> {
  return aiPrincipal.run({ orgId: orgId ?? null, userId: userId ?? null }, fn);
}

/** The Arctic user id bound around the current piece of work, if any (see {@link withAiPrincipal}). */
export function aiPrincipalUserId(): string | undefined {
  return aiPrincipal.getStore()?.userId ?? undefined;
}

/** The code a refused call throws: `playground_ai_daily_limit:<limit>` (lib/ai-error-messages.ts words it). */
export const PLAYGROUND_AI_LIMIT_CODE = "playground_ai_daily_limit";
/** A call nothing bound a workspace to: refused on the playground rather than charged to nobody. */
export const PLAYGROUND_AI_UNATTRIBUTED_CODE = "playground_ai_unattributed";

/** The UTC day a call is counted under, YYYY-MM-DD. */
export function aiDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Count one model call against its workspace's allowance for today (UTC), or
 * throw when the allowance is spent. Off the playground: returns at once and
 * touches nothing.
 *
 * Counted before the call goes out, in one statement that only increments
 * below the limit, so concurrent calls cannot overrun it; a call that then
 * fails has still used its slot, which is what stops a retry loop spending
 * the box's key.
 */
export async function chargePlaygroundAiCall(now = new Date()): Promise<void> {
  if (!playgroundOn()) return;
  const { aiDailyLimit } = requirePlaygroundSettings();
  const orgId = aiPrincipal.getStore()?.orgId;
  if (!orgId) {
    console.warn("[playground] refused a model call with no workspace bound to it");
    throw new Error(PLAYGROUND_AI_UNATTRIBUTED_CODE);
  }
  const refused = new Error(`${PLAYGROUND_AI_LIMIT_CODE}:${aiDailyLimit}`);
  if (aiDailyLimit <= 0) throw refused;
  const db = getDb();
  if (!db) throw new Error("playground: the AI allowance needs DATABASE_URL");
  const rows = await db<{ calls: number }[]>`
    insert into playground_ai_calls (org_id, day, calls) values (${orgId}, ${aiDay(now)}, 1)
    on conflict (org_id, day) do update set calls = playground_ai_calls.calls + 1
      where playground_ai_calls.calls < ${aiDailyLimit}
    returning calls`;
  if (rows.length === 0) throw refused;
}
