import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { aiAvailable } from "@/lib/ai/client";
import { policyRow } from "@/lib/ai/policy";
import type { Database } from "@/lib/db/client";

// The summary content level (spec §6.8, §12 item 5): a channel that may not be shown what a visitor wrote can still
// be shown the agent's own internal summary of the conversation. One run is asked for when the thread opens and at
// each handoff — the two moments somebody is about to read the card and decide whether to pick the conversation up.
//
// A `system` run: no actor to authorise, never dispatched to the visitor (lib/ai/worker.ts dispatches only `agent`
// runs), and not invalidated by the conversation moving on (lib/ai/policy.ts's `system` branch) — a summary of a
// conversation that has had another message is still a summary. If it cannot be asked for, or it fails, the card
// falls back to the metadata shape; nothing waits for it and no visitor ever notices.

/**
 * The inbox's own daily limit, counted in its own scope.
 *
 * DEPARTURE from §12's "reserved against the instance cap and the inbox's daily limit": there is no instance cap to
 * reserve against any more. `COMMUNICATIONS_AI_INSTANCE_DAILY_LIMIT` was retired on 21 October
 * (`packages/shared/src/env/retired.ts`) — the same day this spec was written — because how much AI an instance may
 * spend is Codefox Admin's per-app limit, not Culpeo's.
 *
 * And deliberately not the agent's `auto:<inbox>` scope, though it is held to the same number: that limit is the
 * operator's answer to "how many visitors a day may this inbox's agent answer unreviewed", and charging a staff
 * channel's summaries to it would let a Slack channel starve the visitor-facing agent of the replies the number was
 * written for. Same ceiling, separate counters.
 */
const scope = (inboxId: string) => `slack:${inboxId}`;

/**
 * Queue one summary for this conversation, or decline to. Returns whether a run was queued.
 *
 * The caller is inside the domain transaction that caused the moment, so a handoff that rolls back asks for
 * nothing. It never throws: a line on a staff channel must not be able to fail a visitor's own write.
 */
export async function requestSlackSummary(tx: Database, conversationId: string, inboxId: string): Promise<boolean> {
  // "Offered only while assistance is configured" (§12). Settings refuses the level without a provider; this is the
  // other half, for a provider taken away afterwards — the card falls back instead of queueing runs that can only
  // fail.
  if (!aiAvailable()) return false;
  // One at a time. A handoff that opens the thread is both moments at once, and two runs would summarise the same
  // conversation twice for one card.
  const pending = await tx.execute(sql`
    select 1 from ai_runs where conversation_id = ${conversationId} and kind = 'summary' and origin = 'system'
      and state in ('queued', 'running') limit 1`);
  if (pending.length) return false;
  const conversations = await tx.execute(sql`select version from conversations where id = ${conversationId}`);
  if (!conversations[0]) return false;
  const policy = await policyRow(tx, inboxId);
  // DEPARTURE from §12's "offered only while assistance is configured", deliberately stricter: an inbox whose
  // assistance is off has been told by its operator that the agent does not work here, and spending its model
  // budget on summaries anyway would be a feature arriving without consent. The staff summary path refuses the same
  // way (`ai_off` in lib/ai/service.ts), and the card falls back if an administrator turns assistance off later.
  if (policy.mode === "off") return false;
  const reservation = await tx.execute(sql`
    insert into ai_daily_budgets (scope, day, reserved)
    values (${scope(inboxId)}, (clock_timestamp() at time zone 'UTC')::date, 1)
    on conflict (scope, day) do update set reserved = ai_daily_budgets.reserved + 1
    where ai_daily_budgets.reserved < ${policy.auto_daily_limit} returning reserved`);
  if (!reservation.length) return false;
  const inbox = await tx.execute(sql`select knowledge_revision from inboxes where id = ${inboxId}`);
  // `conversation_version` and `policy_revision` are recorded rather than checked for a system run: what they would
  // guard against — sending something written for an older conversation — cannot happen, because nothing is sent.
  await tx.execute(sql`
    insert into ai_runs (id, inbox_id, conversation_id, actor_user_id, origin, request_id, kind, conversation_version, policy_revision, knowledge_revision)
    values (${randomUUID()}, ${inboxId}, ${conversationId}, null, 'system', ${randomUUID()}::uuid, 'summary',
      ${Number(conversations[0].version)}, ${policy.revision}, ${Number(inbox[0]!.knowledge_revision)})`);
  return true;
}

export type SlackSummary =
  /** `newer` is how many messages arrived after the summary was written, so the card can say how stale it is. */
  | { state: "ready"; body: string; at: Date; newer: number }
  | { state: "pending" }
  | { state: "unavailable" };

/** The newest system summary for this conversation, as the card needs it. */
export async function slackSummaryFor(db: Database, conversationId: string): Promise<SlackSummary> {
  const rows = await db.execute(sql`
    select state, body, completed_at from ai_runs
    where conversation_id = ${conversationId} and kind = 'summary' and origin = 'system'
    order by created_at desc, id desc limit 1`);
  const run = rows[0] as { state: string; body: string | null; completed_at: Date | string | null } | undefined;
  if (!run) return { state: "unavailable" };
  if (run.state === "queued" || run.state === "running") return { state: "pending" };
  if (run.state !== "ready" || !run.body || !run.completed_at) return { state: "unavailable" };
  const at = new Date(run.completed_at);
  const newer = await db.execute(sql`
    select count(*)::int as n from messages where conversation_id = ${conversationId} and created_at > ${at.toISOString()}`);
  return { state: "ready", body: run.body, at, newer: Number(newer[0]?.n ?? 0) };
}
