import "server-only";
import type { TransactionSql } from "postgres";
import { getDb } from "@/lib/db";
import { PLAIN_KEY_ID, openTranscriptText, sealTranscriptText } from "@/lib/transcript-crypto";
import { ACTIVE_STATUSES } from "@/lib/types";
import { isAgentAssistEnabled } from "../config";
import { isCallType, type CallType } from "./call-type";

/**
 * Persistence boundary for Sidecar Agent Assist.
 *
 * Same tenancy discipline as the sidecar store: every query includes org_id
 * even though meeting_id is a foreign key — callers must never accidentally
 * turn an opaque id into a cross-tenant capability. Unlike sidecar_sessions
 * there is no in-memory fallback: cards are an audit and measurement trail,
 * so without durable storage the capability stays inert (fail closed) rather
 * than pretending to persist.
 *
 * Card text (headline, evidence) is transcript-derived — evidence is a
 * verbatim quote — so it is sealed at rest exactly like
 * `transcript_segments.text` (lib/transcript-crypto.ts), under the row's
 * `key_id`. Reads accept NULL/'plain' rows as plaintext.
 */

export interface AssistState {
  meetingId: string;
  orgId: string;
  /** Effective arming: stored arming AND a meeting that has not ended. */
  armed: boolean;
  runCount: number;
  lastErrorCode: string | null;
  /** The meeting is over (done/failed/cancelled/not recorded): it can never be armed again. */
  ended: boolean;
  /**
   * The stored call type override (agent-assist-jev) and who set it. Null =
   * no override: the prior from meeting data (./call-type) is in force.
   */
  callType: CallType | null;
  callTypeSource: "jev" | "user" | null;
}

/** Which provider decided a card (null on cards from before it was recorded). */
export type AssistCardProvider = "jev" | "ai" | "local";

export interface AssistCard {
  id: string;
  factId: string;
  headline: string;
  evidence: string | null;
  triggerSeq: number;
  latencyMs: number;
  status: "active" | "replaced" | "dismissed" | "useful";
  createdAt: string;
  provider: AssistCardProvider | null;
}

/** Why an arm/disarm (or a call-type change) did not happen. */
export type AssistArmFailure = "not_found" | "meeting_ended";

export type AssistArmResult =
  | { ok: true; state: AssistState }
  | { ok: false; code: AssistArmFailure };

/** The pool, or an open transaction: helpers run inside and outside one. */
type Db = NonNullable<ReturnType<typeof getDb>> | TransactionSql;

interface SessionRow {
  meeting_id: string;
  org_id: string;
  armed: number;
  run_count: number;
  last_error_code: string | null;
  call_type: string | null;
  call_type_source: string | null;
}

interface CardRow {
  id: string;
  meeting_id: string;
  fact_id: string;
  headline: string;
  evidence: string | null;
  key_id: string | null;
  trigger_seq: number;
  latency_ms: number;
  status: AssistCard["status"];
  created_at: string;
  provider: string | null;
}

const SESSION_COLUMNS = [
  "meeting_id",
  "org_id",
  "armed",
  "run_count",
  "last_error_code",
  "call_type",
  "call_type_source",
];
const CARD_COLUMNS = [
  "id",
  "meeting_id",
  "fact_id",
  "headline",
  "evidence",
  "key_id",
  "trigger_seq",
  "latency_ms",
  "status",
  "created_at",
  "provider",
];

const PROVIDERS: readonly string[] = ["jev", "ai", "local"];

/**
 * Meetings a card may still land on / that may be armed: every status whose
 * bot is (or is about to be) working, plus `upcoming` so a rep can arm before
 * the call. Allow-listed rather than deny-listed so a future terminal status
 * fails closed.
 */
const ARMABLE_STATUSES = [...ACTIVE_STATUSES, "upcoming"] as const;

/** AAD binds each sealed field to its card and meeting: a value cannot be moved. */
function cardTextSlot(meetingId: string, cardId: string, field: "headline" | "evidence") {
  return { meetingId, segId: `agent-assist-card:${cardId}:${field}` };
}

function sealCardText(
  meetingId: string,
  cardId: string,
  headline: string,
  evidence: string | null,
): { headline: string; evidence: string | null; keyId: string } {
  const sealedHeadline = sealTranscriptText(headline, cardTextSlot(meetingId, cardId, "headline"));
  const sealedEvidence =
    evidence === null
      ? null
      : sealTranscriptText(evidence, cardTextSlot(meetingId, cardId, "evidence"));
  return {
    headline: sealedHeadline.text,
    evidence: sealedEvidence?.text ?? null,
    keyId: sealedHeadline.keyId,
  };
}

/**
 * Open a stored card's text. A row whose key is gone (root rotated without
 * PREVIOUS) or that fails authentication yields null — the caller drops the
 * text rather than serving ciphertext or failing the whole panel.
 */
function openCardText(row: CardRow): { headline: string; evidence: string | null } | null {
  try {
    return {
      headline: openTranscriptText(
        row.headline,
        row.key_id,
        cardTextSlot(row.meeting_id, row.id, "headline"),
      ),
      evidence:
        row.evidence === null
          ? null
          : openTranscriptText(
              row.evidence,
              row.key_id,
              cardTextSlot(row.meeting_id, row.id, "evidence"),
            ),
    };
  } catch {
    return null;
  }
}

function decodeCard(row: CardRow): AssistCard {
  // Unreadable text degrades to an empty headline (the route falls back to
  // the pack title) and no evidence; the measurement fields stay intact.
  const text = openCardText(row) ?? { headline: "", evidence: null };
  return {
    id: row.id,
    factId: row.fact_id,
    headline: text.headline,
    evidence: text.evidence,
    triggerSeq: Number(row.trigger_seq) || 0,
    latencyMs: Number(row.latency_ms) || 0,
    status: row.status,
    createdAt: row.created_at,
    provider: PROVIDERS.includes(row.provider ?? "") ? (row.provider as AssistCardProvider) : null,
  };
}

/**
 * Insert the default (unarmed) session row, but only through a same-org
 * meeting so a guessed meeting id can never materialize foreign state.
 * `on conflict do nothing` makes concurrent first touches race-safe. Writers
 * only: reads never create rows.
 */
async function ensureSessionRow(db: Db, meetingId: string, orgId: string, now: string): Promise<void> {
  await db`
    insert into sidecar_agent_assist_sessions (meeting_id, org_id, created_at, updated_at)
    select id, ${orgId}, ${now}, ${now}
      from meetings where id = ${meetingId} and org_id = ${orgId}
    on conflict (meeting_id) do nothing`;
}

/** Same-org meeting status, or null when the meeting is foreign or missing. */
async function meetingStatus(db: Db, meetingId: string, orgId: string): Promise<string | null> {
  const [row] = await db<{ status: string | null }[]>`
    select status from meetings where id = ${meetingId} and org_id = ${orgId} limit 1`;
  return row ? (row.status ?? "") : null;
}

function isArmable(status: string): boolean {
  return (ARMABLE_STATUSES as readonly string[]).includes(status);
}

/**
 * State without writing: the stored row when there is one, else the default
 * unarmed state — as long as the meeting is a same-org meeting.
 */
async function readState(db: Db, meetingId: string, orgId: string): Promise<AssistState | null> {
  const status = await meetingStatus(db, meetingId, orgId);
  if (status === null) return null;
  const ended = !isArmable(status);
  const [row] = await db<SessionRow[]>`
    select ${db(SESSION_COLUMNS)}
      from sidecar_agent_assist_sessions
     where meeting_id = ${meetingId} and org_id = ${orgId}
     limit 1`;
  return {
    meetingId,
    orgId,
    armed: !ended && row?.armed === 1,
    runCount: Math.max(0, Number(row?.run_count) || 0),
    lastErrorCode: row?.last_error_code ?? null,
    ended,
    // Anything off-enum in the column reads as "no override" — fail to the prior.
    callType: isCallType(row?.call_type) ? row.call_type : null,
    callTypeSource:
      isCallType(row?.call_type) && (row?.call_type_source === "jev" || row?.call_type_source === "user")
        ? row.call_type_source
        : null,
  };
}

/**
 * Read-only: never writes (the pump calls this on every transcript chunk of
 * every meeting). No row yet means the default unarmed state. Null for
 * foreign or missing meetings.
 */
export async function getAssistState(
  meetingId: string,
  orgId: string,
): Promise<AssistState | null> {
  if (!isAgentAssistEnabled()) return null;
  const db = getDb();
  if (!db) return null;
  return await readState(db, meetingId, orgId);
}

/**
 * Arm or disarm, with the reason when it could not happen. Arming creates the
 * session row and is refused once the meeting has ended; disarming never
 * creates a row (no row already means unarmed).
 */
export async function armAssist(
  meetingId: string,
  orgId: string,
  armed: boolean,
): Promise<AssistArmResult | null> {
  if (!isAgentAssistEnabled()) return null;
  const db = getDb();
  if (!db) return null;
  const now = new Date().toISOString();
  return db.begin(async (tx): Promise<AssistArmResult> => {
    const status = await meetingStatus(tx, meetingId, orgId);
    if (status === null) return { ok: false, code: "not_found" };
    if (armed && !isArmable(status)) return { ok: false, code: "meeting_ended" };
    if (armed) await ensureSessionRow(tx, meetingId, orgId, now);
    await tx`
      update sidecar_agent_assist_sessions
         set armed = ${armed ? 1 : 0}, updated_at = ${now}
       where meeting_id = ${meetingId} and org_id = ${orgId} and armed <> ${armed ? 1 : 0}`;
    const state = await readState(tx, meetingId, orgId);
    return state ? { ok: true, state } : { ok: false, code: "not_found" };
  });
}

/**
 * Persisted auto-disarm for the meeting-finished path. Returns whether a row
 * went from armed to unarmed. Independent of the status gate in
 * {@link getAssistState}, which already treats an ended meeting as unarmed.
 */
export async function disarmAssistForMeeting(meetingId: string, orgId: string): Promise<boolean> {
  if (!isAgentAssistEnabled()) return false;
  const db = getDb();
  if (!db) return false;
  const result = await db`
    update sidecar_agent_assist_sessions
       set armed = 0, updated_at = ${new Date().toISOString()}
     where meeting_id = ${meetingId} and org_id = ${orgId} and armed = 1`;
  return result.count > 0;
}

/** Webhook-shaped {@link disarmAssistForMeeting}: the bot's meeting, in its own org. */
export async function disarmAssistByBotId(botId: string): Promise<boolean> {
  if (!isAgentAssistEnabled()) return false;
  const db = getDb();
  if (!db) return false;
  const result = await db`
    update sidecar_agent_assist_sessions
       set armed = 0, updated_at = ${new Date().toISOString()}
     where armed = 1
       and exists (select 1 from meetings m
                    where m.bot_id = ${botId}
                      and m.id = sidecar_agent_assist_sessions.meeting_id
                      and m.org_id = sidecar_agent_assist_sessions.org_id)`;
  return result.count > 0;
}

/**
 * Increments run_count; an absent patch key keeps the stored value, null
 * clears. Creates the (unarmed) row when missing so a run is never lost —
 * in practice the pump only runs after an arm, which created it.
 */
export async function recordAssistRun(
  meetingId: string,
  orgId: string,
  patch: { lastRunMs?: number; lastErrorCode?: string | null },
): Promise<void> {
  if (!isAgentAssistEnabled()) return;
  const db = getDb();
  if (!db) return;
  const hasRunMs = patch.lastRunMs !== undefined;
  const hasErrorCode = Object.prototype.hasOwnProperty.call(patch, "lastErrorCode");
  const now = new Date().toISOString();
  await db.begin(async (tx) => {
    await ensureSessionRow(tx, meetingId, orgId, now);
    await tx`
      update sidecar_agent_assist_sessions
         set run_count = run_count + 1,
             last_run_ms = case when ${hasRunMs ? 1 : 0}::int = 1
                                then ${hasRunMs ? Math.max(0, Math.round(patch.lastRunMs as number)) : null}::int
                                else last_run_ms end,
             last_error_code = case when ${hasErrorCode ? 1 : 0}::int = 1
                                    then ${hasErrorCode ? (patch.lastErrorCode ?? null) : null}::text
                                    else last_error_code end,
             updated_at = ${now}
       where meeting_id = ${meetingId} and org_id = ${orgId}`;
  });
}

/**
 * Store a call type. A 'user' choice always lands (and is what Jev can never
 * override); a 'jev' one lands only while the rep has not chosen — enforced
 * in the UPDATE, so a Jev pass racing a click cannot undo the click. Refused
 * on an ended meeting (nothing left to classify) and on a foreign one. The
 * value is re-checked against the enum here too: this is the last line before
 * the column.
 */
export async function setAssistCallType(
  meetingId: string,
  orgId: string,
  callType: CallType,
  source: "jev" | "user",
): Promise<AssistArmResult | null> {
  if (!isCallType(callType)) throw new Error("assist_bad_call_type");
  if (!isAgentAssistEnabled()) return null;
  const db = getDb();
  if (!db) return null;
  const now = new Date().toISOString();
  return db.begin(async (tx): Promise<AssistArmResult> => {
    const status = await meetingStatus(tx, meetingId, orgId);
    if (status === null) return { ok: false, code: "not_found" };
    if (!isArmable(status)) return { ok: false, code: "meeting_ended" };
    await ensureSessionRow(tx, meetingId, orgId, now);
    await tx`
      update sidecar_agent_assist_sessions
         set call_type = ${callType}, call_type_source = ${source}, updated_at = ${now}
       where meeting_id = ${meetingId} and org_id = ${orgId}
         and (${source}::text = 'user' or coalesce(call_type_source, '') <> 'user')`;
    const state = await readState(tx, meetingId, orgId);
    return state ? { ok: true, state } : { ok: false, code: "not_found" };
  });
}

/**
 * Count an "I need help" press, and a miss when the pack had no answer. Only
 * counts and a timestamp — the follow-up reads the transcript around
 * last_help_at, so no transcript text is copied here. Creates the (unarmed)
 * row: help works without live cards on.
 */
export async function recordHelpRequest(
  meetingId: string,
  orgId: string,
  outcome: { answered: boolean },
): Promise<void> {
  if (!isAgentAssistEnabled()) return;
  const db = getDb();
  if (!db) return;
  const now = new Date().toISOString();
  await db.begin(async (tx) => {
    await ensureSessionRow(tx, meetingId, orgId, now);
    await tx`
      update sidecar_agent_assist_sessions
         set help_requests = help_requests + 1,
             help_misses = help_misses + ${outcome.answered ? 0 : 1}::int,
             last_help_at = ${now},
             updated_at = ${now}
       where meeting_id = ${meetingId} and org_id = ${orgId}`;
  });
}

/** The meeting's "I need help" press count (0 with no row): the help lane's cap reads it. */
export async function countHelpRequests(meetingId: string, orgId: string): Promise<number> {
  if (!isAgentAssistEnabled()) return 0;
  const db = getDb();
  if (!db) return 0;
  const [row] = await db<{ help_requests: number }[]>`
    select help_requests from sidecar_agent_assist_sessions where meeting_id = ${meetingId} and org_id = ${orgId}`;
  return row?.help_requests ?? 0;
}

/**
 * Inserts the new active card and demotes the prior one in the same
 * transaction. Refused (null) unless the meeting is a same-org meeting that is
 * armed and has not ended — checked inside the transaction, so a pass still in
 * flight when the operator disarms (or the call ends) cannot land a card.
 *
 * `requireArmed: false` is the "I need help" lane: the rep asked for this one
 * card, so it lands on a live meeting whether or not automatic cards are on
 * (tenancy and liveness are still checked, and the session row is created).
 */
export async function insertAssistCard(
  meetingId: string,
  orgId: string,
  card: {
    factId: string;
    headline: string;
    evidence: string | null;
    triggerSeq: number;
    triggerAt: string;
    latencyMs: number;
    provider?: AssistCardProvider | null;
  },
  options: { requireArmed?: boolean } = {},
): Promise<AssistCard | null> {
  const requireArmed = options.requireArmed ?? true;
  if (!isAgentAssistEnabled()) return null;
  const db = getDb();
  if (!db) return null;
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const sealed = sealCardText(meetingId, id, card.headline, card.evidence);
  return db.begin(async (tx): Promise<AssistCard | null> => {
    // Tenancy + arming + liveness first: when any fails, nothing is demoted
    // and nothing is inserted. `for update of s` locks the session row, which
    // serializes this meeting's card inserts against each other and against a
    // disarm: a second pass waits here, then demotes this card rather than
    // colliding with it on the one-active index.
    if (!requireArmed) {
      const status = await meetingStatus(tx, meetingId, orgId);
      if (status === null || !isArmable(status)) return null;
      await ensureSessionRow(tx, meetingId, orgId, now);
    }
    const [eligible] = await tx`
      select 1
        from meetings m
        join sidecar_agent_assist_sessions s
          on s.meeting_id = m.id and s.org_id = m.org_id
       where m.id = ${meetingId} and m.org_id = ${orgId} and (s.armed = 1 or ${requireArmed ? 1 : 0}::int = 0)
         and m.status in ${tx(ARMABLE_STATUSES)}
       limit 1
         for update of s`;
    if (!eligible) return null;
    // One visible card at a time, enforced by the partial unique index
    // (at most one active per meeting): demote BEFORE inserting the newcomer.
    await tx`
      update sidecar_agent_assist_cards
         set status = 'replaced'
       where meeting_id = ${meetingId} and org_id = ${orgId} and status = 'active'`;
    await tx`
      insert into sidecar_agent_assist_cards
        (id, meeting_id, org_id, fact_id, headline, evidence, key_id,
         trigger_seq, trigger_at, latency_ms, provider, status, created_at)
      values (${id}, ${meetingId}, ${orgId}, ${card.factId}, ${sealed.headline},
              ${sealed.evidence}, ${sealed.keyId}, ${card.triggerSeq}, ${card.triggerAt},
              ${card.latencyMs}, ${card.provider ?? null}, 'active', ${now})`;
    return {
      id,
      factId: card.factId,
      headline: card.headline,
      evidence: card.evidence,
      triggerSeq: card.triggerSeq,
      latencyMs: card.latencyMs,
      status: "active",
      createdAt: now,
      provider: card.provider ?? null,
    };
  });
}

/**
 * Records the user verdict. An `active` card and a just-`replaced` one both
 * accept it — a newer card landing between render and click must not lose the
 * measurement — and a replaced card never becomes active again (the verdict
 * is its final status). Settled cards (useful/dismissed) and foreign or
 * unknown ids are null.
 */
export async function actOnAssistCard(
  meetingId: string,
  orgId: string,
  cardId: string,
  action: "useful" | "dismissed",
  actedBy: string,
): Promise<AssistCard | null> {
  if (!isAgentAssistEnabled()) return null;
  const db = getDb();
  if (!db) return null;
  const result = await db`
    update sidecar_agent_assist_cards
       set status = ${action}, acted_by = ${actedBy}, acted_at = ${new Date().toISOString()}
     where id = ${cardId} and meeting_id = ${meetingId} and org_id = ${orgId}
       and status in ('active', 'replaced')`;
  if (result.count !== 1) return null;
  const [row] = await db<CardRow[]>`
    select ${db(CARD_COLUMNS)}
      from sidecar_agent_assist_cards
     where id = ${cardId} and meeting_id = ${meetingId} and org_id = ${orgId}
     limit 1`;
  return row ? decodeCard(row) : null;
}

export async function listAssistCards(
  meetingId: string,
  orgId: string,
  limit = 20,
): Promise<AssistCard[]> {
  if (!isAgentAssistEnabled()) return [];
  const db = getDb();
  if (!db) return [];
  const rows = await db<CardRow[]>`
    select ${db(CARD_COLUMNS)}
      from sidecar_agent_assist_cards
     where meeting_id = ${meetingId} and org_id = ${orgId}
     order by created_at desc, seq desc
     limit ${Math.max(0, Math.floor(limit))}`;
  return rows.map(decodeCard);
}

/** Fact ids shown within the window — the pump's dedupe input. */
export async function recentFactIds(
  meetingId: string,
  orgId: string,
  windowMs: number,
): Promise<Set<string>> {
  if (!isAgentAssistEnabled()) return new Set();
  const db = getDb();
  if (!db) return new Set();
  const cutoff = new Date(Date.now() - Math.max(0, windowMs)).toISOString();
  const rows = await db<{ fact_id: string }[]>`
    select distinct fact_id
      from sidecar_agent_assist_cards
     where meeting_id = ${meetingId} and org_id = ${orgId} and created_at >= ${cutoff}`;
  return new Set(rows.map((row) => row.fact_id));
}

/**
 * Transcript redaction: drop every card's transcript-derived text for the
 * meeting (evidence to NULL, headline to ''), keeping the measurement trail
 * (fact id, status, verdict, latency). Returns how many cards were scrubbed.
 *
 * Whole meeting, not "cards whose window held the removed lines": a card's
 * window is the pump's last-N segments at trigger time and the headline is a
 * model paraphrase of anything in it, so no text match is reliable, and the
 * window size is owned by the pump. Over-scrubbing loses only already-shown
 * card text on a call that is over; under-scrubbing would keep removed words.
 *
 * Deliberately NOT flag-gated: cards written while the feature was on must
 * still be scrubbed after it is switched off. A no-op when the table was
 * never created. The caller reclaims the deleted space afterwards.
 */
export async function scrubAssistCardText(meetingId: string, orgId: string): Promise<number> {
  const db = getDb();
  if (!db) return 0;
  const [table] = await db<{ t: string | null }[]>`
    select to_regclass('sidecar_agent_assist_cards') as t`;
  if (!table?.t) return 0;
  const result = await db`
    update sidecar_agent_assist_cards
       set headline = '', evidence = null, key_id = ${PLAIN_KEY_ID}
     where meeting_id = ${meetingId} and org_id = ${orgId}
       and (headline <> '' or evidence is not null)`;
  return result.count;
}
