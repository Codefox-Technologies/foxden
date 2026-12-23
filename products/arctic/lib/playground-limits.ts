import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { getDb, openTitle } from "./db";
import { isAdminEmail } from "./tenancy";
import { ACTIVE_STATUSES } from "./types";
import {
  PLAYGROUND_BOTS_PER_PERSON,
  PLAYGROUND_INSTALL_REFUSAL,
  playgroundOn,
  requirePlaygroundSettings,
} from "./playground";

/**
 * Each does nothing off the playground. A workspace is one person there, so "per person" is counted by the
 * meeting's `org_id`.
 */

/**
 * Null when allowed, always so off the playground. On it only `ADMIN_EMAILS`: every user administers a
 * workspace, none of them the box.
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

function playgroundBotLimitMessage(title: string | null): string {
  const where = title ? ` "${title}"` : " another meeting";
  return (
    `Your playground notetaker is already in${where}. The playground runs one notetaker per person at a time: ` +
    "stop that one, or wait for it to leave, then send it again."
  );
}

/**
 * The caller writes the meeting row a moment after `createBot` returns, and until then the database cannot see
 * the bot.
 */
const SETTLE_MS = 15_000;

interface InFlight {
  meetingId: string;
  /** Pending while the dispatch runs, then until this time. */
  until: number | null;
}

// globalThis so route bundles share one map; one process serves the playground.
const globalForPlayground = globalThis as unknown as { __playgroundDispatches?: Map<string, InFlight> };
function inFlight(): Map<string, InFlight> {
  return (globalForPlayground.__playgroundDispatches ??= new Map());
}

export interface PlaygroundBotSlot {
  /** `true` when a bot was accepted. */
  settle(dispatched: boolean): void;
}

/**
 * Null off the playground. Every dispatch comes through here. Sending a bot to the same meeting again is not a
 * second one, and a row older than the cap plus its drain cannot hold a live bot. The in-process marker is set
 * before the database is asked, with no await between, so two racing dispatches cannot both pass.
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
      const rows = await db<{ id: string; title: string | null; sealed: string | null; sealed_key_id: string | null }[]>`
        select id, data->>'title' as title, sealed, sealed_key_id from meetings
         where org_id = ${orgId}
           and id <> ${meetingId}
           and status in ${db([...ACTIVE_STATUSES])}
           and bot_id is not null and bot_id not like 'pending:%'
           and coalesce(data->>'source', '') <> 'tab'
           and coalesce(data->>'botDispatchedAt', started_at) > ${since}
         order by started_at desc
         limit ${PLAYGROUND_BOTS_PER_PERSON}`;
      if (rows.length >= PLAYGROUND_BOTS_PER_PERSON) {
        throw new PlaygroundBotLimitError(playgroundBotLimitMessage(rows[0] ? openTitle(rows[0]) : null));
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

/** In seconds; undefined off the playground. */
export function playgroundMaxMeetingSec(): number | undefined {
  return playgroundOn() ? requirePlaygroundSettings().maxMeetingMinutes * 60 : undefined;
}

/** The workspace a model call is charged to, bound around each piece of work that makes one. */
const aiPrincipal = new AsyncLocalStorage<{ orgId: string | null; userId: string | null }>();

/**
 * `userId` is the person the work is for, or absent. Admin meters the call on them (`externalUserId`); nothing
 * else about them leaves.
 */
export function withAiPrincipal<T>(
  orgId: string | null | undefined,
  fn: () => Promise<T>,
  userId?: string | null,
): Promise<T> {
  return aiPrincipal.run({ orgId: orgId ?? null, userId: userId ?? null }, fn);
}

export function aiPrincipalUserId(): string | undefined {
  return aiPrincipal.getStore()?.userId ?? undefined;
}

/** Thrown as `playground_ai_daily_limit:<limit>`. */
const PLAYGROUND_AI_LIMIT_CODE = "playground_ai_daily_limit";
/** No workspace was bound: refused rather than charged to nobody. */
export const PLAYGROUND_AI_UNATTRIBUTED_CODE = "playground_ai_unattributed";

/** UTC, YYYY-MM-DD. */
export function aiDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Counted before the call goes out, in one statement that only increments below the limit, so calls at once
 * cannot overrun it. A call that fails has still used its slot, which stops a retry loop.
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
