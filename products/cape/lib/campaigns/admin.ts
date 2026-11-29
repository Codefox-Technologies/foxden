import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { POWER_GAP_LIMITS, type DialMode } from "./power";
import { db, type DbOrTx, type Tx } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { campaigns } from "@/lib/db/schema/campaigns";
import { leads, lists } from "@/lib/db/schema/lists";
import { clients, numbers } from "@/lib/db/schema/scope";
import { driverConfig } from "@/lib/driver/config";
import { displayCallerNumber } from "@/lib/calls/display";
import { dialLine } from "@/lib/engine/outbound";
import { newId } from "@/lib/ids";
import { logAccess, type RequestMeta } from "@/lib/admin/access-log";
import { BUILTIN_OUTBOUND } from "./builtin";
import { listOutcomeSets, usableOutboundSet } from "./outcome-sets";
import { defaultRetryRules } from "./retry";
import { reportingZone } from "@/lib/reports/reporting-zone";
import { localDateOf, localMidnight } from "@/lib/reports/zone";
import { rulesProblems, type Problem } from "./validate";
import { CAP_LIMITS, DEFAULT_CAPS, OUTCOME_SET_LIMITS, RETRY_LIMITS, RING_LIMITS, SYSTEM_OUTCOME_WORDS, SYSTEM_OUTCOMES,
  type BuiltinOutcomeSet, type CampaignConflict, type CampaignDetail, type CampaignLeadCounts, type CampaignLeadPatch, type CampaignLeadRow,
  type CampaignLeadsPage, type CampaignLeadState, type CampaignListsPut, type CampaignPatch, type CampaignPost, type CampaignPurpose, type CampaignsResponse,
  type CampaignState, type CampaignStatePost, type CampaignSummary, type LeadCloseReason, type LeadHeldReason, type WindowProfile } from "./types";

/**
 * Plan 03 P7: Settings → Campaigns' side (stage 8b-2 builds the screens on it). Admin only, in the web process like the other
 * admin pages; every change writes its access-log row in the same transaction, and names the version it read (409
 * `stale_version` when someone else moved it). The engine reads campaigns at the dial, the join and the fence — so a pause,
 * a tightened cap or a new set takes effect on the very next evaluation, a call already decided included.
 *
 *  - **Create**: a draft, with the defaults where nothing is given — 25 s ring, the built-in outbound set and its default
 *    rules, the default caps, the line's hours (the SA marketing hours for sales).
 *  - **Edit**: the rules are checked against the set they will be read with; a purpose changes only while it holds no list.
 *  - **State**: draft → active ⇄ paused; anything → archived, which is final. Running needs a caller ID of the campaign's
 *    client (review fixes M7); any outbound set will do, since the console draws a call's own set's keys (8b-2 lifted M2).
 *    Archiving lets go of its lists the way a removal does (M3).
 *  - **Lists**: only this client's, of this kind of call, not archived, in no other campaign (the database holds the same).
 *    A list leaves only while none of its leads is in flight — on a call, held for a person, or waiting for a wrap-up —
 *    and its leads are then plain preview again (review fixes I2: `letGo`).
 *  - **Leads**: a page of them by state (names: access-logged); a lead's own caller ID; and a held lead released by a person
 *    with a reason (CB-24: an unknown placement is never retried by itself — a person decides it may be).
 */
type Actor = { userId: string; meta: RequestMeta };
export type CampaignResult = { status: "ok"; campaign: CampaignDetail } | { status: "not_found" } | { status: "invalid"; issues: Problem[] }
  | { status: "conflict"; code: CampaignConflict; inFlight?: number };

const invalidAt = (path: string, message: string) => ({ status: "invalid" as const, issues: [{ path, message }] as Problem[] });
const ZERO: CampaignLeadCounts = { new: 0, due: 0, resting: 0, previewing: 0, blocked: 0, done: 0 };

async function leadCounts(q: DbOrTx, ids: string[]): Promise<Map<string, CampaignLeadCounts>> {
  if (!ids.length) return new Map();
  const rows = await q.execute<{ campaign_id: string; bucket: keyof CampaignLeadCounts; n: number }>(sql`SELECT l.campaign_id,
      CASE WHEN ld.state = 'resting' AND ld.next_eligible_at <= clock_timestamp() THEN 'due' ELSE ld.state END AS bucket, count(*)::int AS n
    FROM leads ld JOIN lists l ON l.id = ld.list_id WHERE l.campaign_id IN (${sql.join(ids.map(i => sql`${i}`), sql`, `)}) GROUP BY 1, 2`);
  const out = new Map<string, CampaignLeadCounts>();
  for (const r of rows) out.set(r.campaign_id, { ...(out.get(r.campaign_id) ?? ZERO), [r.bucket]: Number(r.n) });
  return out;
}

/**
 * Stage 10 P2: each campaign's calls today — dials, connects and contacts as the outbound report defines them, from its
 * buckets since local midnight in the reporting zone (so the card and Reports → Outbound always agree).
 */
async function todayCounts(q: DbOrTx, ids: string[]): Promise<Map<string, CampaignSummary["today"]>> {
  if (!ids.length) return new Map();
  const zone = await reportingZone();
  const since = new Date(localMidnight(localDateOf(Date.now(), zone), zone)).toISOString();
  const rows = await q.execute<{ campaign_id: string; dials: number; connects: number; contacts: number }>(sql`SELECT campaign_id,
      sum(dials)::int AS dials, sum(connects)::int AS connects, sum(contacts)::int AS contacts FROM report_attempt_buckets
    WHERE campaign_id IN (${sql.join(ids.map(i => sql`${i}`), sql`, `)}) AND slot_start >= ${since}::timestamptz GROUP BY 1`);
  return new Map(rows.map(r => [r.campaign_id, { dials: Number(r.dials), connects: Number(r.connects), contacts: Number(r.contacts) }]));
}
const NO_CALLS: CampaignSummary["today"] = { dials: 0, connects: 0, contacts: 0 };

async function summaries(q: DbOrTx, tenantId: string, id?: string): Promise<CampaignSummary[]> {
  const rows = await q.select({ c: campaigns, client: clients.name, lists: sql<number>`(SELECT count(*)::int FROM lists WHERE campaign_id = ${campaigns.id})` })
    .from(campaigns).innerJoin(clients, eq(clients.id, campaigns.clientId))
    .where(and(eq(campaigns.tenantId, tenantId), ...(id ? [eq(campaigns.id, id)] : []))).orderBy(desc(campaigns.createdAt)).limit(200);
  const [counts, today] = await Promise.all([leadCounts(q, rows.map(r => r.c.id)), todayCounts(q, rows.map(r => r.c.id))]);
  return rows.map(({ c, client, lists: n }) => ({ id: c.id, name: c.name, state: c.state as CampaignState, clientId: c.clientId, clientName: client,
    purpose: c.purpose as CampaignPurpose, lists: Number(n), leads: counts.get(c.id) ?? ZERO, today: today.get(c.id) ?? NO_CALLS, version: c.version, updatedAt: c.updatedAt.toISOString() }));
}

export async function campaignDetail(q: DbOrTx, tenantId: string, id: string): Promise<CampaignDetail | null> {
  const [summary] = await summaries(q, tenantId, id);
  if (!summary) return null;
  const [c] = await q.select().from(campaigns).where(eq(campaigns.id, id));
  const [set] = await q.execute<{ id: string; name: string; version: number; builtin_key: string | null }>(sql`SELECT id, name, version, builtin_key
    FROM outcome_sets WHERE id = ${c.outcomeSetId}`);
  // 8b-2: the subqueries name `lists.id` outright — drizzle renders a single table's column unqualified (`"id"`), which inside
  // them is the lead's own id, so `remaining` read 0 for every list.
  const held = await q.select({ id: lists.id, name: lists.name, state: lists.state, numberId: lists.numberId,
    remaining: sql<number>`(SELECT count(*)::int FROM leads WHERE leads.list_id = lists.id AND state <> 'done')`,
    resting: sql<number>`(SELECT count(*)::int FROM leads WHERE leads.list_id = lists.id AND state = 'resting' AND next_eligible_at > clock_timestamp())` }).from(lists)
    .where(eq(lists.campaignId, id)).orderBy(asc(lists.createdAt));
  const [by] = await q.select({ name: sql<string>`COALESCE(NULLIF(${users.name}, ''), ${users.email})` }).from(users).where(eq(users.id, c.createdBy));
  return { ...summary, numberId: c.numberId, windowProfile: c.windowProfile as WindowProfile, ringSeconds: c.ringSeconds,
    dialMode: c.dialMode as DialMode, powerGapSeconds: c.powerGapSeconds,
    outcomeSet: { id: set.id, name: set.name, version: set.version, builtin: set.builtin_key as BuiltinOutcomeSet | null }, retryRules: c.retryRules,
    caps: { lifetime: c.capLifetime, daily: c.capDaily, rolling24h: c.capRolling24h },
    listsDetail: held.map(l => ({ id: l.id, name: l.name, state: l.state, remaining: Number(l.remaining), resting: Number(l.resting), numberId: l.numberId })),
    createdBy: by?.name ?? c.createdBy, createdAt: c.createdAt.toISOString(), activatedAt: c.activatedAt?.toISOString() ?? null,
    archivedAt: c.archivedAt?.toISOString() ?? null };
}

export async function listCampaigns(tenantId: string): Promise<CampaignsResponse> {
  const cs = await db.select({ id: clients.id, name: clients.name }).from(clients).where(eq(clients.tenantId, tenantId)).orderBy(clients.name);
  const lines = await db.select({ id: numbers.id, clientId: numbers.clientId, label: numbers.label, e164: numbers.e164 }).from(numbers)
    .where(and(eq(numbers.tenantId, tenantId), eq(numbers.driver, driverConfig().id))).orderBy(numbers.createdAt, numbers.id);
  const ready = await db.select({ id: lists.id, name: lists.name, clientId: lists.clientId, purpose: lists.purpose, campaignId: lists.campaignId,
    remaining: sql<number>`(SELECT count(*)::int FROM leads WHERE leads.list_id = lists.id AND state <> 'done')` }).from(lists)
    .where(and(eq(lists.tenantId, tenantId), inArray(lists.state, ["queued", "processing", "ready"]))).orderBy(desc(lists.createdAt)).limit(500);
  return { campaigns: await summaries(db, tenantId),
    outcomeSets: (await listOutcomeSets(tenantId)).filter(s => s.direction === "outbound" && !s.archived),
    clients: cs.map(c => ({ ...c, lines: lines.filter(l => l.clientId === c.id).map(l => ({ id: l.id, label: l.label, number: displayCallerNumber(l.e164) })) })),
    lists: ready.map(l => ({ ...l, purpose: l.purpose as CampaignPurpose | null, remaining: Number(l.remaining) })),
    systemOutcomes: SYSTEM_OUTCOMES.map(code => ({ code, label: SYSTEM_OUTCOME_WORDS[code], retryable: code !== "invalid-number" })),
    limits: { ring: RING_LIMITS, caps: CAP_LIMITS, retry: RETRY_LIMITS, outcomeSet: OUTCOME_SET_LIMITS, powerGap: POWER_GAP_LIMITS },
    defaults: { caps: DEFAULT_CAPS, ringSeconds: RING_LIMITS.default, windowProfile: "line-hours" } };
}

/** A line the campaign (or a lead) may present: one of this client's numbers on this instance's driver. */
async function clientLine(tx: Tx, tenantId: string, clientId: string, numberId: string): Promise<boolean> {
  const [line] = await tx.select({ id: numbers.id }).from(numbers).where(and(eq(numbers.id, numberId), eq(numbers.tenantId, tenantId), eq(numbers.clientId, clientId),
    eq(numbers.driver, driverConfig().id)));
  return !!line;
}

export async function createCampaign(actor: Actor, tenantId: string, body: CampaignPost): Promise<CampaignResult> {
  const r = await db.transaction(async tx => {
    const [client] = await tx.select({ id: clients.id }).from(clients).where(and(eq(clients.id, body.clientId), eq(clients.tenantId, tenantId)));
    if (!client) return invalidAt("clientId", "That isn’t one of this instance’s clients.");
    if (body.numberId && !(await clientLine(tx, tenantId, body.clientId, body.numberId))) return { status: "conflict", code: "no_line" } as const;
    const set = await usableOutboundSet(tx, tenantId, body.outcomeSetId ?? BUILTIN_OUTBOUND.id);
    if (!set) return { status: "conflict", code: "outcome_set_unavailable" } as const;
    const retryRules = body.retryRules ?? defaultRetryRules(set.definition);
    const problems = rulesProblems(retryRules, set.definition, "retryRules");
    if (problems.length) return { status: "invalid", issues: problems } as const;
    const caps = body.caps ?? DEFAULT_CAPS;
    const id = newId("cmp");
    await tx.insert(campaigns).values({ id, tenantId, clientId: body.clientId, name: body.name, purpose: body.purpose, numberId: body.numberId ?? null,
      windowProfile: body.windowProfile ?? (body.purpose === "sales" ? "za-cpa" : "line-hours"), ringSeconds: body.ringSeconds ?? RING_LIMITS.default,
      dialMode: body.dialMode ?? "preview", powerGapSeconds: body.powerGapSeconds ?? POWER_GAP_LIMITS.default,
      outcomeSetId: set.id, retryRules, capLifetime: caps.lifetime, capDaily: caps.daily, capRolling24h: caps.rolling24h, createdBy: actor.userId, updatedBy: actor.userId });
    await logAccess(tx, { userId: actor.userId, action: "admin.campaign.create", subject: `campaign:${id}`, meta: actor.meta,
      detail: { name: body.name, clientId: body.clientId, purpose: body.purpose, outcomeSetId: set.id } });
    return { status: "ok", id } as const;
  });
  return r.status === "ok" ? { status: "ok", campaign: (await campaignDetail(db, tenantId, r.id))! } : r;
}

/**
 * 8b-1 review fixes (I2, M3): the leads of lists about to leave their campaign, locked before the campaign row is — the dial
 * locks the lead, then reads its campaign FOR SHARE, so taking them in the same order lets a removal and a dial take turns
 * without a deadlock: a dial already deciding commits first (and its call is then in flight), one that starts later reads
 * the list after the removal.
 */
async function lockLeadsOf(tx: Tx, listIds: string[]): Promise<void> {
  if (listIds.length) await tx.execute(sql`SELECT id FROM leads WHERE list_id IN (${sql.join(listIds.map(i => sql`${i}`), sql`, `)}) AND state <> 'done'
    ORDER BY id FOR UPDATE`);
}
/**
 * Let lists go from their campaign (a removal, or the campaign archived): refused while any of their leads is in flight — a
 * call from it still live (ringing or answered), or the lead held for a person (an unknown placement, CB-24; an answer with
 * no wrap-up) — with the count. Otherwise their leads are plain preview again under the list's own rules (8a): a resting
 * lead goes back to new and every plan is cleared, so nothing is stranded; a closed lead stays closed. The caller holds the
 * locks (`lockLeadsOf`, then the campaign).
 */
async function letGo(tx: Tx, listIds: string[]): Promise<{ inFlight: number } | null> {
  if (!listIds.length) return null;
  const ids = sql.join(listIds.map(i => sql`${i}`), sql`, `);
  const [{ n }] = await tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM leads ld WHERE ld.list_id IN (${ids}) AND ld.state <> 'done'
    AND (ld.state = 'blocked' OR ld.verdict = 'held' OR EXISTS (SELECT 1 FROM outbound_attempts a JOIN interactions i ON i.id = a.interaction_id
      WHERE a.source = 'list' AND a.source_ref = ld.id AND i.state = 'live'))`);
  if (Number(n) > 0) return { inFlight: Number(n) };
  await tx.execute(sql`UPDATE leads SET state = CASE WHEN state = 'resting' THEN 'new' ELSE state END, verdict = NULL, verdict_reason = NULL,
    verdict_attempt_id = NULL, verdict_at = NULL, next_eligible_at = NULL, next_number_id = NULL WHERE list_id IN (${ids}) AND state <> 'done'`);
  await tx.update(lists).set({ campaignId: null, updatedAt: sql`clock_timestamp()` }).where(inArray(lists.id, listIds));
  return null;
}
/** M7: a campaign with no caller ID of its own runs only while the line default is a number of its client. */
async function borrowsAnotherLine(tx: Tx, tenantId: string, c: typeof campaigns.$inferSelect): Promise<boolean> {
  if (c.numberId) return false;
  const line = await dialLine(tx, tenantId, null);
  return !!line && line.clientId !== c.clientId;
}

/** The campaign locked for a change, or why it can't change. */
async function lockedFor(tx: Tx, tenantId: string, id: string, version: number): Promise<typeof campaigns.$inferSelect | { status: "not_found" } | { status: "conflict"; code: CampaignConflict }> {
  const [c] = await tx.select().from(campaigns).where(and(eq(campaigns.id, id), eq(campaigns.tenantId, tenantId))).for("update");
  if (!c) return { status: "not_found" };
  if (c.state === "archived") return { status: "conflict", code: "archived" };
  if (c.version !== version) return { status: "conflict", code: "stale_version" };
  return c;
}

export async function updateCampaign(actor: Actor, tenantId: string, id: string, body: CampaignPatch): Promise<CampaignResult> {
  const r = await db.transaction(async tx => {
    const c = await lockedFor(tx, tenantId, id, body.version);
    if ("status" in c) return c;
    const purpose = body.purpose ?? c.purpose;
    if (body.purpose && body.purpose !== c.purpose) {
      const [held] = await tx.select({ id: lists.id }).from(lists).where(eq(lists.campaignId, id)).limit(1);
      if (held) return { status: "conflict", code: "has_lists" } as const;
    }
    const windowProfile = body.windowProfile ?? (purpose === "sales" ? "za-cpa" : c.windowProfile);
    if (purpose === "sales" && windowProfile !== "za-cpa")
      return invalidAt("windowProfile", "A sales campaign keeps the South African marketing hours.");
    if (body.numberId && !(await clientLine(tx, tenantId, c.clientId, body.numberId))) return { status: "conflict", code: "no_line" } as const;
    const set = await usableOutboundSet(tx, tenantId, body.outcomeSetId ?? c.outcomeSetId);
    if (!set) return { status: "conflict", code: "outcome_set_unavailable" } as const;
    const retryRules = body.retryRules ?? c.retryRules;
    const problems = rulesProblems(retryRules, set.definition, "retryRules");
    if (problems.length) return { status: "invalid", issues: problems } as const;
    const caps = body.caps ?? { lifetime: c.capLifetime, daily: c.capDaily, rolling24h: c.capRolling24h };
    await tx.update(campaigns).set({ name: body.name ?? c.name, purpose, windowProfile, numberId: body.numberId === undefined ? c.numberId : body.numberId,
      ringSeconds: body.ringSeconds ?? c.ringSeconds, dialMode: body.dialMode ?? c.dialMode, powerGapSeconds: body.powerGapSeconds ?? c.powerGapSeconds, outcomeSetId: set.id, retryRules, capLifetime: caps.lifetime, capDaily: caps.daily, capRolling24h: caps.rolling24h,
      version: c.version + 1, updatedBy: actor.userId, updatedAt: sql`clock_timestamp()` }).where(eq(campaigns.id, id));
    await logAccess(tx, { userId: actor.userId, action: "admin.campaign.update", subject: `campaign:${id}`, meta: actor.meta,
      detail: { version: c.version + 1, changed: Object.keys(body).filter(k => k !== "version") } });
    return { status: "ok" } as const;
  });
  return r.status === "ok" ? { status: "ok", campaign: (await campaignDetail(db, tenantId, id))! } : r;
}

const MOVES: Record<string, readonly string[]> = { draft: ["active", "archived"], active: ["paused", "archived"], paused: ["active", "archived"] };

export async function moveCampaign(actor: Actor, tenantId: string, id: string, body: CampaignStatePost): Promise<CampaignResult> {
  const r = await db.transaction(async tx => {
    // M3: archiving lets go of its lists — their leads are locked first, as a removal locks them (`lockLeadsOf`).
    const held = body.to === "archived" ? (await tx.select({ id: lists.id }).from(lists).where(and(eq(lists.tenantId, tenantId), eq(lists.campaignId, id)))
      .orderBy(asc(lists.id))).map(l => l.id) : [];
    await lockLeadsOf(tx, held);
    const [c] = await tx.select().from(campaigns).where(and(eq(campaigns.id, id), eq(campaigns.tenantId, tenantId))).for("update");
    if (!c) return { status: "not_found" } as const;
    if (!(MOVES[c.state] ?? []).includes(body.to)) return { status: "conflict", code: "invalid_transition" } as const;
    if (c.version !== body.version) return { status: "conflict", code: "stale_version" } as const;
    if (body.to === "active") {
      // Running needs a set it can still read its rules with.
      const set = await usableOutboundSet(tx, tenantId, c.outcomeSetId);
      if (!set) return { status: "conflict", code: "outcome_set_unavailable" } as const;
      const problems = rulesProblems(c.retryRules, set.definition, "retryRules");
      if (problems.length) return { status: "invalid", issues: problems } as const;
      if (await borrowsAnotherLine(tx, tenantId, c)) return { status: "conflict", code: "no_caller_id" } as const;
    }
    // The version check above saw every change to its lists (each bumps it), so `held` is still what it holds.
    const busy = body.to === "archived" ? await letGo(tx, held) : null;
    if (busy) return { status: "conflict", code: "leads_in_flight", inFlight: busy.inFlight } as const;
    await tx.update(campaigns).set({ state: body.to, version: c.version + 1, updatedBy: actor.userId, updatedAt: sql`clock_timestamp()`,
      ...(body.to === "active" && !c.activatedAt ? { activatedAt: sql`clock_timestamp()` } : {}),
      ...(body.to === "archived" ? { archivedAt: sql`clock_timestamp()`, archivedBy: actor.userId } : {}) }).where(eq(campaigns.id, id));
    await logAccess(tx, { userId: actor.userId, action: "admin.campaign.state", subject: `campaign:${id}`, meta: actor.meta,
      detail: { from: c.state, to: body.to, ...(body.to === "archived" ? { detached: held } : {}) } });
    return { status: "ok" } as const;
  });
  return r.status === "ok" ? { status: "ok", campaign: (await campaignDetail(db, tenantId, id))! } : r;
}

export async function setCampaignLists(actor: Actor, tenantId: string, id: string, body: CampaignListsPut): Promise<CampaignResult> {
  const r = await db.transaction(async tx => {
    const wanted = [...new Set(body.listIds)];
    // I2: the leads of the lists it would let go, locked before the campaign row (`lockLeadsOf`); the version check below
    // refuses the change if its lists moved in between.
    const leaving = (await tx.select({ id: lists.id }).from(lists).where(and(eq(lists.tenantId, tenantId), eq(lists.campaignId, id))).orderBy(asc(lists.id)))
      .map(l => l.id).filter(x => !wanted.includes(x));
    await lockLeadsOf(tx, leaving);
    const c = await lockedFor(tx, tenantId, id, body.version);
    if ("status" in c) return c;
    const rows = wanted.length ? await tx.select().from(lists).where(and(eq(lists.tenantId, tenantId), inArray(lists.id, wanted))).for("update") : [];
    if (rows.length !== wanted.length || rows.some(l => l.clientId !== c.clientId || l.purpose !== c.purpose || !["queued", "processing", "ready"].includes(l.state)
      || (l.campaignId !== null && l.campaignId !== id))) return { status: "conflict", code: "list_unavailable" } as const;
    const before = (await tx.select({ id: lists.id }).from(lists).where(eq(lists.campaignId, id))).map(l => l.id);
    const removed = before.filter(x => !wanted.includes(x)), added = wanted.filter(x => !before.includes(x));
    const busy = await letGo(tx, removed);
    if (busy) return { status: "conflict", code: "leads_in_flight", inFlight: busy.inFlight } as const;
    if (added.length) await tx.update(lists).set({ campaignId: id, updatedAt: sql`clock_timestamp()` }).where(inArray(lists.id, added));
    await tx.update(campaigns).set({ version: c.version + 1, updatedBy: actor.userId, updatedAt: sql`clock_timestamp()` }).where(eq(campaigns.id, id));
    await logAccess(tx, { userId: actor.userId, action: "admin.campaign.lists", subject: `campaign:${id}`, meta: actor.meta, detail: { added, removed } });
    return { status: "ok" } as const;
  });
  return r.status === "ok" ? { status: "ok", campaign: (await campaignDetail(db, tenantId, id))! } : r;
}

export const LEADS_PAGE = 100;
const STATES: readonly CampaignLeadState[] = ["new", "previewing", "resting", "blocked", "done"];

async function leadRows(q: DbOrTx, where: ReturnType<typeof sql>): Promise<CampaignLeadRow[]> {
  const rows = await q.execute<{ id: string; list_id: string; row_number: number; name: string; state: CampaignLeadState; close_reason: LeadCloseReason | null;
    verdict: string | null; verdict_reason: string | null; next_eligible_at: Date | null; next_e164: string | null; attempts: number; last_at: Date | null;
    caller_number_id: string | null }>(sql`SELECT ld.id, ld.list_id, ld.row_number, ld.name, ld.state, ld.close_reason, ld.verdict, ld.verdict_reason,
      ld.next_eligible_at, n.e164 AS next_e164, ld.caller_number_id,
      (SELECT count(*)::int FROM outbound_attempts a WHERE a.source = 'list' AND a.source_ref = ld.id AND a.placement <> 'never-executed') AS attempts,
      (SELECT max(a.created_at) FROM outbound_attempts a WHERE a.source = 'list' AND a.source_ref = ld.id) AS last_at
    FROM leads ld JOIN lists l ON l.id = ld.list_id LEFT JOIN lead_numbers n ON n.id = ld.next_number_id WHERE ${where}`);
  return rows.map(r => ({ id: r.id, listId: r.list_id, row: r.row_number, name: r.name, state: r.state, closeReason: r.close_reason,
    heldReason: r.verdict === "held" ? r.verdict_reason as LeadHeldReason : null, nextEligibleAt: r.next_eligible_at ? new Date(r.next_eligible_at).toISOString() : null,
    nextNumber: r.next_e164 ? displayCallerNumber(r.next_e164) : null, attempts: Number(r.attempts), lastAttemptAt: r.last_at ? new Date(r.last_at).toISOString() : null,
    callerNumberId: r.caller_number_id }));
}

export async function campaignLeads(actor: Actor, tenantId: string, id: string, q: { state: CampaignLeadState | null; page: number }): Promise<CampaignLeadsPage | null> {
  const [c] = await db.select({ id: campaigns.id }).from(campaigns).where(and(eq(campaigns.id, id), eq(campaigns.tenantId, tenantId)));
  if (!c) return null;
  const where = sql`l.campaign_id = ${id} ${q.state && STATES.includes(q.state) ? sql`AND ld.state = ${q.state}` : sql``}`;
  const [{ n }] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM leads ld JOIN lists l ON l.id = ld.list_id WHERE ${where}`);
  const page = Math.max(1, q.page);
  const rows = await leadRows(db, sql`${where} ORDER BY ld.list_id, ld.row_number LIMIT ${LEADS_PAGE} OFFSET ${(page - 1) * LEADS_PAGE}`);
  // Names are personal data: the read is logged, as a list's report is.
  if (rows.length) await logAccess(db, { userId: actor.userId, action: "admin.campaign.leads", subject: `campaign:${id}`, meta: actor.meta, detail: { state: q.state, page } });
  return { leads: rows, page, pages: Math.max(1, Math.ceil(Number(n) / LEADS_PAGE)), total: Number(n) };
}

export type LeadResult = { status: "ok"; lead: CampaignLeadRow } | { status: "not_found" } | { status: "conflict"; code: "no_line" | "not_held" };

export async function patchLead(actor: Actor, tenantId: string, campaignId: string, leadId: string, body: CampaignLeadPatch): Promise<LeadResult> {
  const r = await db.transaction(async tx => {
    const [lead] = await tx.select({ id: leads.id, clientId: leads.clientId }).from(leads).innerJoin(lists, eq(lists.id, leads.listId))
      .where(and(eq(leads.id, leadId), eq(leads.tenantId, tenantId), eq(lists.campaignId, campaignId))).for("update", { of: leads });
    if (!lead) return { status: "not_found" } as const;
    if (body.callerNumberId !== undefined) {
      if (body.callerNumberId && !(await clientLine(tx, tenantId, lead.clientId, body.callerNumberId))) return { status: "conflict", code: "no_line" } as const;
      await tx.update(leads).set({ callerNumberId: body.callerNumberId }).where(eq(leads.id, leadId));
      await logAccess(tx, { userId: actor.userId, action: "admin.campaign.lead_caller_id", subject: `lead:${leadId}`, meta: actor.meta,
        detail: { campaignId, callerNumberId: body.callerNumberId } });
    }
    if (body.release) {
      const released = await releaseInTx(tx, actor, tenantId, leadId, body.release.reason);
      if (released === "not_found") return { status: "not_found" } as const;
      if (released !== "ok") return { status: "conflict", code: released } as const;
    }
    return { status: "ok" } as const;
  });
  if (r.status !== "ok") return r;
  const [lead] = await leadRows(db, sql`ld.id = ${leadId}`);
  return { status: "ok", lead };
}

/**
 * CB-24: a lead held for a person — an attempt whose placement is unknown, or an answered call never wrapped up — is
 * released by a named person with a reason: it may be called from now (the admission still checks every rule then,
 * another call to the person still in progress included).
 */
export async function releaseLead(actor: Actor, tenantId: string, leadId: string, reason: string): Promise<{ status: "ok" } | { status: "not_found" } | { status: "conflict"; code: "not_held" }> {
  return db.transaction(async tx => {
    const r = await releaseInTx(tx, actor, tenantId, leadId, reason);
    return r === "ok" ? { status: "ok" } as const : r === "not_found" ? { status: "not_found" } as const : { status: "conflict", code: r } as const;
  });
}

async function releaseInTx(tx: Tx, actor: Actor, tenantId: string, leadId: string, reason: string): Promise<"ok" | "not_found" | "not_held"> {
  const [lead] = await tx.select().from(leads).where(and(eq(leads.id, leadId), eq(leads.tenantId, tenantId))).for("update");
  if (!lead) return "not_found";
  if (lead.state === "done" || (lead.state !== "blocked" && lead.verdict !== "held")) return "not_held";
  await tx.update(leads).set({ verdict: "retry", verdictReason: "released", nextEligibleAt: sql`clock_timestamp()`, verdictAt: sql`clock_timestamp()`,
    ...(lead.state === "blocked" ? { state: "resting" } : {}) }).where(eq(leads.id, leadId));
  await logAccess(tx, { userId: actor.userId, action: "admin.campaign.lead_release", subject: `lead:${leadId}`, meta: actor.meta,
    detail: { reason, from: lead.verdictReason, attemptId: lead.verdictAttemptId } });
  return "ok";
}
