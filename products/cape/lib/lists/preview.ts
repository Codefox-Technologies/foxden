import { and, asc, eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { leadNumbers, leads, lists } from "@/lib/db/schema/lists";
import { logAccess, type RequestMeta } from "@/lib/admin/access-log";
import { readCallingSettings, teamOf } from "@/lib/admin/calling";
import { displayCallerNumber } from "@/lib/calls/display";
import { admitCall, type Purpose } from "@/lib/outbound/admission";
import { admissionFacts, dialLine } from "@/lib/engine/outbound";
import { listBasis } from "./source";
import { campaigns } from "@/lib/db/schema/campaigns";
import { releaseHold } from "@/lib/campaigns/verdict";
import { outcomeLabelSql } from "@/lib/campaigns/outcome-label";
import { PREVIEW_HOLD_MINUTES, type ListPurpose, type PreviewLead, type PreviewResponse, type RowReason, type SkipResult } from "./types";

/**
 * Plan 03 P6: the agent's Preview card — one lead at a time, held by her alone.
 *
 *  - **Next lead** (`POST /api/agent/preview`) gives her the lead she already holds, or takes the next one: the oldest
 *    ready list of a kind her team may make (or the list she picked), leads never skipped first, then in the file's
 *    order — `FOR UPDATE SKIP LOCKED`, and the database allows one held lead per agent (`leads_one_held_idx`), so two
 *    agents never preview the same lead and two tabs of one agent show the same one.
 *  - **The card** says who, the callee's local time (their zone), for each number "Calling permitted now" or the
 *    rules that refuse it — `admitCall` on the facts the dial would read, recorded nowhere (only a dial writes a row) —
 *    and every call this client already made to those numbers.
 *  - **Skip** puts an uncalled lead back behind the rest; once she has placed a call from it, the same button is
 *    **Next lead** and closes it (`called`). Retry rules are P7's.
 *  - **A hold lapses** after `PREVIEW_HOLD_MINUTES` with no call live from it: back to the list if it was never called,
 *    closed if it was — read whenever anyone asks for a lead, so nothing waits on a sweep.
 *  - **On a campaign's list** (plan 03 P7): only while the campaign is active; a lead resting for a retry is offered once
 *    it is due (before the never-called ones of its list); letting go of a lead after a call takes the plan its last
 *    attempt left (`lib/campaigns/verdict.ts` `releaseHold`: resting, closed, or held for a person) instead of closing it.
 */
/** A lead whose hold follows the retry engine: on a campaign's list, or carrying a plan from one. */
const ruled = (ld: ReturnType<typeof sql>) => sql`(EXISTS (SELECT 1 FROM lists l WHERE l.id = ${ld}.list_id AND l.campaign_id IS NOT NULL)
  OR ${ld}.verdict IS NOT NULL OR ${ld}.next_eligible_at IS NOT NULL)`;
/** A list whose leads may be offered: not in a campaign (8a), or in an active one. */
const offered = (l: ReturnType<typeof sql>) => sql`(${l}.campaign_id IS NULL OR EXISTS (SELECT 1 FROM campaigns c WHERE c.id = ${l}.campaign_id AND c.state = 'active'))`;
const live = (leadId: ReturnType<typeof sql>) => sql`EXISTS (SELECT 1 FROM outbound_attempts a JOIN interactions i ON i.id = a.interaction_id
  WHERE a.source = 'list' AND a.source_ref = ${leadId} AND i.state = 'live')`;
const calledSince = (leadId: ReturnType<typeof sql>, since: ReturnType<typeof sql>) => sql`EXISTS (SELECT 1 FROM outbound_attempts a
  WHERE a.source = 'list' AND a.source_ref = ${leadId} AND a.created_at >= ${since} AND a.placement IN ('placed', 'unknown'))`;

export async function releaseStaleHolds(tx: Tx, tenantId: string): Promise<void> {
  const ld = sql`ld.id`;
  // Plan 03 P7: a campaign lead's lapsed hold takes the plan its last attempt left.
  const stale = await tx.execute<{ id: string; called: boolean }>(sql`SELECT ld.id, ${calledSince(ld, sql`ld.claimed_at`)} AS called FROM leads ld
    WHERE ld.tenant_id = ${tenantId} AND ld.state = 'previewing' AND ld.claimed_at < clock_timestamp() - ${PREVIEW_HOLD_MINUTES} * interval '1 minute'
      AND NOT ${live(ld)} AND ${ruled(sql`ld`)} FOR UPDATE OF ld`);
  for (const r of stale) {
    const [lead] = await tx.select().from(leads).where(eq(leads.id, r.id));
    await releaseHold(tx, lead, { by: lead.claimedBy, called: r.called, skip: false });
  }
  await tx.execute(sql`UPDATE leads ld SET
      state = CASE WHEN ${calledSince(ld, sql`ld.claimed_at`)} THEN 'done' ELSE 'new' END,
      closed_at = CASE WHEN ${calledSince(ld, sql`ld.claimed_at`)} THEN clock_timestamp() END,
      close_reason = CASE WHEN ${calledSince(ld, sql`ld.claimed_at`)} THEN 'called' END,
      closed_by = CASE WHEN ${calledSince(ld, sql`ld.claimed_at`)} THEN ld.claimed_by END,
      claimed_by = NULL, claimed_at = NULL
    WHERE ld.tenant_id = ${tenantId} AND ld.state = 'previewing'
      AND ld.claimed_at < clock_timestamp() - ${PREVIEW_HOLD_MINUTES} * interval '1 minute' AND NOT ${live(ld)} AND NOT ${ruled(sql`ld`)}`);
}

/**
 * Take the next lead for her — the card's Next lead, and (plan 07 P3) a power run's next call: the oldest ready list of a
 * kind her team may make (or the one list asked for; a power run asks for its campaign's lists), resting campaign leads
 * that are due first, then the never-skipped, then file order; `FOR UPDATE SKIP LOCKED`, and only while she holds none
 * (`leads_one_held_idx`). The caller holds her `lead-hold` lock. `exclude`: leads already tried in this step. Returns the
 * lead taken, or null (none callable, or a second tab of hers took one a moment ago — the database keeps her to one).
 */
export async function claimNextLead(tx: Tx, args: { tenantId: string; userId: string; enabled: readonly string[]; listId?: string | null;
  campaignId?: string | null; exclude?: readonly string[] }): Promise<string | null> {
  if (!args.enabled.length) return null;
  const exclude = args.exclude?.length ? sql`AND ld.id <> ALL(${`{${args.exclude.join(",")}}`}::text[])` : sql``;
  const [next] = await tx.execute<{ id: string }>(sql`SELECT ld.id FROM leads ld JOIN lists l ON l.id = ld.list_id
    WHERE l.tenant_id = ${args.tenantId} AND l.state = 'ready' AND l.purpose = ANY(${`{${args.enabled.join(",")}}`}::text[]) AND ${offered(sql`l`)}
      ${args.listId ? sql`AND l.id = ${args.listId}` : sql``} ${args.campaignId ? sql`AND l.campaign_id = ${args.campaignId}` : sql``} ${exclude}
      AND (ld.state = 'new' OR (l.campaign_id IS NOT NULL AND ld.state = 'resting' AND ld.next_eligible_at <= clock_timestamp()))
      AND EXISTS (SELECT 1 FROM lead_numbers n WHERE n.lead_id = ld.id AND n.active)
    ORDER BY l.created_at, (ld.state = 'resting') DESC, ld.next_eligible_at NULLS LAST, ld.skipped_at NULLS FIRST, ld.row_number
    FOR UPDATE OF ld SKIP LOCKED LIMIT 1`);
  if (!next) return null;
  const taken = await tx.execute(sql`UPDATE leads SET state = 'previewing', claimed_by = ${args.userId}, claimed_at = clock_timestamp()
    WHERE id = ${next.id} AND state IN ('new', 'resting') AND NOT EXISTS (SELECT 1 FROM leads WHERE claimed_by = ${args.userId} AND state = 'previewing') RETURNING id`);
  return taken.length ? next.id : null;
}

async function viewer(userId: string) {
  const [u] = await db.select({ role: users.role, teamLead: users.teamLead }).from(users).where(eq(users.id, userId));
  return u ?? null;
}

export async function preview(args: { userId: string; tenantId: string; claim: boolean; listId?: string | null; meta: RequestMeta }): Promise<PreviewResponse> {
  const u = await viewer(args.userId);
  if (!u) return { lists: [], lead: null, empty: "no_lists" };
  const settings = await readCallingSettings(db, args.tenantId);
  const enabled = settings.purposes[teamOf(u)] as ListPurpose[];
  return db.transaction(async tx => {
    // One agent's requests (two tabs asking at once) take turns: she holds one lead, and both are shown it.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`lead-hold:${args.userId}`}))`);
    await releaseStaleHolds(tx, args.tenantId);
    const open = await tx.execute<{ id: string; name: string; purpose: ListPurpose; remaining: number }>(sql`SELECT l.id, l.name, l.purpose,
        (SELECT count(*)::int FROM leads ld WHERE ld.list_id = l.id AND ld.state <> 'done') AS remaining
      FROM lists l WHERE l.tenant_id = ${args.tenantId} AND l.state = 'ready' AND l.purpose = ANY(${`{${enabled.join(",")}}`}::text[]) AND ${offered(sql`l`)}
      ORDER BY l.created_at`);
    const listsOut = open.map(l => ({ id: l.id, name: l.name, purpose: l.purpose, remaining: Number(l.remaining) }));
    let [held] = await tx.select().from(leads).where(and(eq(leads.claimedBy, args.userId), eq(leads.state, "previewing")));
    let fresh = false;
    if (!held && args.claim && enabled.length) {
      fresh = await claimNextLead(tx, { tenantId: args.tenantId, userId: args.userId, enabled, listId: args.listId ?? null }) !== null;
      [held] = await tx.select().from(leads).where(and(eq(leads.claimedBy, args.userId), eq(leads.state, "previewing")));
    }
    // A read that took nothing says finished only when nothing is left: leads still to call wait for Preview the next lead.
    if (!held) return { lists: listsOut, lead: null,
      empty: !listsOut.length ? "no_lists" : args.claim || !listsOut.some(l => l.remaining > 0) ? "list_done" : null };
    if (fresh) await logAccess(tx, { userId: args.userId, action: "lead.preview", subject: `lead:${held.id}`, meta: args.meta, detail: { listId: held.listId, row: held.rowNumber } });
    return { lists: listsOut, lead: await previewLead(tx, held, args.userId), empty: null };
  });
}

async function previewLead(tx: Tx, lead: typeof leads.$inferSelect, userId: string): Promise<PreviewLead> {
  const [list] = await tx.select().from(lists).where(eq(lists.id, lead.listId));
  const nums = await tx.select().from(leadNumbers).where(eq(leadNumbers.leadId, lead.id)).orderBy(asc(leadNumbers.position));
  // Plan 03 P7: a campaign's lead — its caller ID by the chain, its campaign's rules on each number's admission read.
  const [campaign] = list.campaignId ? await tx.select().from(campaigns).where(eq(campaigns.id, list.campaignId)) : [];
  // Each number's own line: the caller ID chain's when set, else the line that number would go out on (`dialLine`).
  const chain = lead.callerNumberId ?? list.numberId ?? campaign?.numberId ?? null;
  const lineFor = (to: string | null) => dialLine(tx, lead.tenantId, chain, to);
  const lineWords = (l: Awaited<ReturnType<typeof lineFor>>) => l ? { label: l.label, number: displayCallerNumber(l.e164) } : null;
  const purpose = list.purpose as Purpose;
  const campaignRef = campaign ? { campaignId: campaign.id, leadId: lead.id } : null;
  const numbers = [];
  for (const n of nums) {
    let admission: PreviewLead["numbers"][number]["admission"] = null;
    const line = await lineFor(n.e164);
    if (n.active) {
      const basis = listBasis({ lead, list, number: n });
      const { at, facts } = await admissionFacts(tx, { tenantId: lead.tenantId, clientId: list.clientId!, to: n.e164, fromNumberId: line?.id ?? null,
        exceptAttemptId: null, userId, evidence: basis.evidence, campaign: campaignRef, leadId: lead.id });
      const v = admitCall({ phase: "decision", at, tenantId: lead.tenantId, clientId: list.clientId!, purpose, to: n.e164, fromNumberId: line?.id ?? null,
        evidence: basis.evidence, list: basis.list, campaign: campaignRef }, facts);
      admission = { verdict: v.verdict, reasons: v.reasons };
    }
    numbers.push({ id: n.id, display: displayCallerNumber(n.e164), e164: n.e164, kind: n.kind as PreviewLead["numbers"][number]["kind"], label: n.label,
      active: n.active, inactiveReason: n.inactiveReason as RowReason | null, zone: n.zone, zoneSource: n.zoneSource as "number" | "line", admission,
      line: lineWords(line) });
  }
  const e164s = nums.map(n => n.e164);
  // Stage 8b-2: an answered call's outcome is its wrap-up's (the attempt's disposition), in the words of the set it was dialled under.
  const attempts = e164s.length ? await tx.execute<{ at: Date; e164: string; result: string | null; outcome: string | null; outcome_label: string | null; agent: string | null;
    source: string; interaction_id: string }>(sql`SELECT a.created_at AS at, a.to_e164 AS e164, a.result, COALESCE(a.disposition, i.outcome) AS outcome,
      ${outcomeLabelSql(sql`a.outcome_set_id`, sql`a.outcome_set_version`, sql`a.disposition`)} AS outcome_label, COALESCE(NULLIF(u.name, ''), u.email) AS agent, a.source,
      a.interaction_id FROM outbound_attempts a JOIN interactions i ON i.id = a.interaction_id
      LEFT JOIN agent_sessions s ON s.id = a.agent_session_id LEFT JOIN users u ON u.id = s.user_id
    WHERE a.client_id = ${list.clientId} AND a.to_e164 = ANY(${`{${e164s.join(",")}}`}::text[]) ORDER BY a.created_at DESC LIMIT 10`) : [];
  const ld = sql`${lead.id}`;
  const [flags] = await tx.execute<{ called: boolean; on_call: boolean }>(sql`SELECT ${calledSince(ld, sql`${lead.claimedAt!.toISOString()}::timestamptz`)} AS called,
    ${live(ld)} AS on_call`);
  return { id: lead.id, listId: list.id, listName: list.name, purpose: purpose as ListPurpose, row: lead.rowNumber, name: lead.name, company: lead.company,
    email: lead.email, reference: lead.reference, fields: lead.fields, numbers,
    attempts: attempts.map(a => ({ at: new Date(a.at).toISOString(), e164: a.e164, display: displayCallerNumber(a.e164), result: a.result, outcome: a.outcome,
      outcomeLabel: a.outcome_label, agentName: a.agent, source: a.source, interactionId: a.interaction_id })),
    heldSince: lead.claimedAt!.toISOString(), calledThisHold: flags.called, onCall: flags.on_call,
    line: numbers.find(n => n.active)?.line ?? lineWords(await lineFor(null)),
    campaign: campaign ? { id: campaign.id, name: campaign.name, ringSeconds: campaign.ringSeconds, nextNumberId: lead.nextNumberId,
      nextEligibleAt: lead.nextEligibleAt ? lead.nextEligibleAt.toISOString() : null } : null };
}

/** Skip (an uncalled lead goes back, behind the rest) or — once she has called it — Next lead (closed, `called`). */
export async function skipLead(args: { userId: string; tenantId: string; leadId: string }): Promise<SkipResult> {
  return db.transaction(async tx => {
    const [lead] = await tx.select().from(leads).where(and(eq(leads.id, args.leadId), eq(leads.tenantId, args.tenantId))).for("update");
    if (!lead) return { status: "refused", reason: "not_found" } as const;
    if (lead.state !== "previewing" || lead.claimedBy !== args.userId) return { status: "refused", reason: "not_yours" } as const;
    const ld = sql`${lead.id}`;
    const [f] = await tx.execute<{ called: boolean; on_call: boolean }>(sql`SELECT ${calledSince(ld, sql`${lead.claimedAt!.toISOString()}::timestamptz`)} AS called,
      ${live(ld)} AS on_call`);
    if (f.on_call) return { status: "refused", reason: "on_call" } as const;
    // Plan 03 P7: a campaign's lead takes the plan its last attempt left (or goes back as it was, uncalled).
    const [isRuled] = await tx.execute<{ yes: boolean }>(sql`SELECT ${ruled(sql`ld`)} AS yes FROM leads ld WHERE ld.id = ${lead.id}`);
    if (isRuled.yes) {
      await releaseHold(tx, lead, { by: args.userId, called: f.called, skip: true });
      return { status: f.called ? "closed" : "skipped" } as const;
    }
    if (f.called) {
      await tx.update(leads).set({ state: "done", claimedBy: null, claimedAt: null, closedAt: sql`clock_timestamp()`, closedBy: args.userId, closeReason: "called" })
        .where(eq(leads.id, lead.id));
      return { status: "closed" } as const;
    }
    await tx.update(leads).set({ state: "new", claimedBy: null, claimedAt: null, skippedAt: sql`clock_timestamp()`, skips: sql`${leads.skips} + 1` }).where(eq(leads.id, lead.id));
    return { status: "skipped" } as const;
  });
}
