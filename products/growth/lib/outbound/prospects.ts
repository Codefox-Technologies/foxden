import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { normalizeEmail } from "@/lib/audience/email";
import { suppressAddresses } from "@/lib/audience/suppressions";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { channelPermissions, contacts, enrolments, fennecCompanies, prospects, type FennecRecord, type ProspectSource, type ProspectState } from "@/lib/db/schema";
import { fennecUrlOf } from "@/lib/fennec/owned";
import { linked } from "@/lib/fennec/state";
import { newId } from "@/lib/ids";
import type { Via } from "@/lib/outward/hold";
import { stopFor } from "./engine/stop";
import { reasonsFor, type ReasonRow } from "./reasons";
import { HUMAN_REPLY } from "./results";
import { addressKindOf, regionFrom } from "./regions";
import { basisOf, signedUpSql } from "./basis";
import { decide, type DecidePerson } from "./rules/decide";
import { pickRule, rulesInForce } from "./rules/store";
import { PROSPECT_COPY } from "./words";

/**
 * A contact with no prospect row is `new`; a row is made when someone looks at them, names a reason, or a sequence
 * reaches them.
 */

export type RuleAnswer = "reachable" | "ask_first" | "left_out";

export interface ProspectFilter {
  hasReason?: boolean | null;
  answer?: RuleAnswer | null;
  state?: ProspectState | null;
  region?: string | null;
  source?: ProspectSource | null;
  ownerEmail?: string | null;
  scoreAtLeast?: number | null;
  /** A threshold's id. */
  band?: string | null;
}

export interface ProspectRow {
  contactId: string;
  prospectId: string | null;
  name: string;
  email: string;
  title: string | null;
  company: string | null;
  region: string | null;
  regionHow: string | null;
  state: ProspectState;
  source: ProspectSource | null;
  addressCheck: { verdict: string; at: string } | null;
  ownerEmail: string | null;
  fennecUrl: string | null;
  reasons: ReasonRow[];
  answer: RuleAnswer;
  /** The rule's sentence when it does not allow a first email as it is. */
  answerWords: string | null;
  /** Null while they have none. */
  score: number | null;
  band: string | null;
  /** Their company in Fennec, as scoring reads it: its industry and size, or null. */
  industry: string | null;
  size: string | null;
}

export async function ensureProspect(dbx: DbOrTx, contactId: string, source: ProspectSource): Promise<{ id: string; made: boolean }> {
  const [had] = await dbx.select({ id: prospects.id }).from(prospects).where(eq(prospects.contactId, contactId));
  if (had) return { id: had.id, made: false };
  const [c] = await dbx.select({ email: contacts.email, record: contacts.fennecRecord }).from(contacts).where(eq(contacts.id, contactId));
  const where = c ? regionFrom({ fennecCountry: c.record?.country ?? null, phoneCountry: c.record?.phoneCountry ?? null, address: c.email }) : null;
  const id = newId("prs");
  const [made] = await dbx
    .insert(prospects)
    .values({ id, contactId, source, region: where?.region ?? null, regionHow: where?.how ?? null, addressKind: c ? addressKindOf(c.email) : "named" })
    .onConflictDoNothing({ target: prospects.contactId })
    .returning({ id: prospects.id });
  if (made) return { id: made.id, made: true };
  const [now] = await dbx.select({ id: prospects.id }).from(prospects).where(eq(prospects.contactId, contactId));
  return { id: now!.id, made: false };
}

const domainOf = (email: string): string | null => email.slice(email.lastIndexOf("@") + 1).trim().toLowerCase() || null;

type Scanned = {
  contactId: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  fennecContactId: string | null;
  record: FennecRecord | null;
  signedUp: boolean;
  prospectId: string | null;
  state: ProspectState | null;
  region: string | null;
  regionHow: string | null;
  addressKind: "named" | "role" | "personal" | null;
  soleTrader: boolean | null;
  subscriber: "corporate" | "individual" | "unknown" | null;
  publishedUrl: string | null;
  addressCheck: { verdict: string; at: string } | null;
  source: ProspectSource | null;
  customer: boolean;
  openDeal: boolean;
  score: number | null;
  band: string | null;
  industry: string | null;
  size: string | null;
  outreach: OutreachState | null;
};

const BATCH = 250;

type OutreachState = Extract<ProspectState, "in_sequence" | "reached" | "replied">;
/** Derived on every read from outreach's own rows, so nothing has to remember to write it. */
const OUTREACH_STATE = sql<OutreachState | null>`(SELECT CASE
    WHEN bool_or(e.stop_reason IN ('replied', 'booked') OR EXISTS (SELECT 1 FROM outreach_messages m WHERE m.enrolment_id = e.id AND ${HUMAN_REPLY})) THEN 'replied'
    WHEN bool_or(e.stop_reason = 'talked' OR EXISTS (SELECT 1 FROM enrolment_steps s WHERE s.enrolment_id = e.id AND s.state = 'sent')) THEN 'reached'
    WHEN bool_or(e.state IN ('waiting', 'active', 'paused')) THEN 'in_sequence'
  END FROM enrolments e WHERE e.contact_id = ${contacts.id})`;
/** A person's own mark (not a fit, left alone) stands; otherwise what outreach did, else the mark. */
const stateOf = (marked: ProspectState | null, outreach: OutreachState | null): ProspectState =>
  marked === "not_a_fit" || marked === "left_alone" ? marked : (outreach ?? marked ?? "new");

async function scan(dbx: DbOrTx, after: string | null, limit: number, only?: string): Promise<Scanned[]> {
  return (await dbx
    .select({
      contactId: contacts.id,
      email: contacts.email,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      company: contacts.company,
      fennecContactId: contacts.fennecContactId,
      record: contacts.fennecRecord,
      signedUp: signedUpSql(),
      prospectId: prospects.id,
      state: prospects.state,
      region: prospects.region,
      regionHow: prospects.regionHow,
      addressKind: prospects.addressKind,
      soleTrader: prospects.soleTrader,
      subscriber: prospects.subscriber,
      publishedUrl: prospects.publishedUrl,
      addressCheck: prospects.addressCheck,
      source: prospects.source,
      customer: sql<boolean>`EXISTS (SELECT 1 FROM fennec_deals d WHERE ${contacts.fennecContactId} = ANY (d.contact_fennec_ids) AND d.status = 'won')`,
      openDeal: sql<boolean>`EXISTS (SELECT 1 FROM fennec_deals d WHERE ${contacts.fennecContactId} = ANY (d.contact_fennec_ids) AND d.status = 'open')`,
      score: sql<number | null>`(SELECT s.value::float8 FROM contact_scores s WHERE s.contact_id = ${contacts.id} AND s.score_key = 'main')`,
      band: sql<string | null>`(SELECT s.band FROM contact_scores s WHERE s.contact_id = ${contacts.id} AND s.score_key = 'main')`,
      industry: fennecCompanies.vertical,
      size: fennecCompanies.companySize,
      outreach: OUTREACH_STATE,
    })
    .from(contacts)
    .leftJoin(prospects, eq(prospects.contactId, contacts.id))
    .leftJoin(fennecCompanies, and(eq(fennecCompanies.id, contacts.fennecCompanyId), isNull(fennecCompanies.goneAt)))
    .where(and(isNull(contacts.archivedAt), linked() ? eq(contacts.managedBy, "fennec") : undefined, after ? gt(contacts.id, after) : undefined, only ? eq(contacts.id, only) : undefined))
    .orderBy(asc(contacts.id))
    .limit(limit)) as Scanned[];
}

async function context(dbx: DbOrTx, rows: readonly Scanned[], now: Date) {
  const ids = rows.map((r) => r.contactId);
  const agreed = ids.length
    ? await dbx
        .selectDistinctOn([channelPermissions.contactId], { contactId: channelPermissions.contactId, state: channelPermissions.state })
        .from(channelPermissions)
        .where(and(inArray(channelPermissions.contactId, ids), eq(channelPermissions.channel, "outreach")))
        .orderBy(channelPermissions.contactId, sql`${channelPermissions.at} DESC`)
    : [];
  const unanswered = ids.length
    ? await dbx.selectDistinct({ contactId: enrolments.contactId }).from(enrolments).where(and(inArray(enrolments.contactId, ids), eq(enrolments.stopReason, "asked_once_no_answer")))
    : [];
  const reasons = await reasonsFor(dbx, rows.map((r) => ({ prospectId: r.prospectId, domain: domainOf(r.email) })), now);
  return {
    agreement: new Map(agreed.map((a) => [a.contactId, a.state])),
    noAnswer: new Set(unanswered.map((u) => u.contactId)),
    reasons,
  };
}

function rowOf(r: Scanned, ctx: Awaited<ReturnType<typeof context>>, rules: Awaited<ReturnType<typeof rulesInForce>>, now: Date): ProspectRow {
  const where = r.region ? { region: r.region, how: r.regionHow } : regionFrom({ fennecCountry: r.record?.country ?? null, phoneCountry: r.record?.phoneCountry ?? null, address: r.email });
  const region = where?.region ?? null;
  const name = [r.firstName, r.lastName].filter(Boolean).join(" ") || r.email;
  const agreement = ctx.agreement.get(r.contactId) ?? null;
  const person: DecidePerson = {
    name: r.firstName || name,
    company: r.company,
    region: region ?? "*",
    addressKind: r.addressKind ?? addressKindOf(r.email),
    soleTrader: r.soleTrader,
    subscriber: r.subscriber ?? "unknown",
    // The one reading admission and the send use, so the page and the send agree.
    basis: basisOf({ agreed: agreement === "granted", customer: r.customer, record: r.record, signedUp: r.signedUp }),
    title: r.record?.jobTitle ?? null,
    publishedUrl: r.publishedUrl,
    ask: agreement === "refused" ? { sentAt: null, closed: "refused" } : ctx.noAnswer.has(r.contactId) ? { sentAt: null, closed: "no_answer" } : null,
  };
  const decision = decide(person, { kind: "email", at: now }, pickRule(rules, region).rule);
  const answer: RuleAnswer = decision.answer === "allowed" ? "reachable" : decision.answer === "ask_once" ? "ask_first" : "left_out";
  return {
    contactId: r.contactId,
    prospectId: r.prospectId,
    name,
    email: r.email,
    title: r.record?.jobTitle ?? null,
    company: r.company,
    region,
    regionHow: where?.how ?? null,
    state: stateOf(r.state, r.outreach),
    source: r.source,
    addressCheck: r.addressCheck,
    ownerEmail: r.record?.ownerEmail ?? null,
    fennecUrl: r.fennecContactId ? fennecUrlOf({ fennecContactId: r.fennecContactId, fennecRecord: r.record }) : null,
    reasons: ctx.reasons.get(r.prospectId ?? `@${domainOf(r.email)}`) ?? [],
    answer,
    answerWords: decision.answer === "wait" || decision.answer === "refused" ? decision.words : null,
    score: r.score === null ? null : Number(r.score),
    band: r.band,
    industry: r.industry,
    size: r.size,
  };
}

function keeps(row: ProspectRow, filter: ProspectFilter): boolean {
  if (filter.state && row.state !== filter.state) return false;
  if (filter.region && row.region !== filter.region) return false;
  if (filter.source && row.source !== filter.source) return false;
  if (filter.ownerEmail && row.ownerEmail?.toLowerCase() !== filter.ownerEmail.toLowerCase()) return false;
  if (filter.answer && row.answer !== filter.answer) return false;
  if (filter.hasReason != null && row.reasons.length > 0 !== filter.hasReason) return false;
  if (filter.scoreAtLeast != null && !(row.score !== null && row.score >= filter.scoreAtLeast)) return false;
  if (filter.band && row.band !== filter.band) return false;
  return true;
}

/**
 * Filters on what is computed are applied as the people are read, so a page is full unless the people ran out; `next`
 * is where to go on from.
 */
export async function listProspects(dbx: DbOrTx, filter: ProspectFilter = {}, opts: { cursor?: string | null; limit?: number; now?: Date } = {}): Promise<{ rows: ProspectRow[]; next: string | null }> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const now = opts.now ?? new Date();
  const rules = await rulesInForce(dbx);
  const rows: ProspectRow[] = [];
  let after = opts.cursor ?? null;
  for (;;) {
    const batch = await scan(dbx, after, BATCH);
    if (batch.length === 0) return { rows, next: null };
    const ctx = await context(dbx, batch, now);
    for (const s of batch) {
      after = s.contactId;
      const row = rowOf(s, ctx, rules, now);
      if (!keeps(row, filter)) continue;
      rows.push(row);
      if (rows.length === limit) return { rows, next: after };
    }
    if (batch.length < BATCH) return { rows, next: null };
  }
}

/** One person as Prospects draws them, or null when Growth does not hold them. */
export async function getProspect(dbx: DbOrTx, contactId: string, now: Date = new Date()): Promise<ProspectRow | null> {
  const rules = await rulesInForce(dbx);
  const [s] = await scan(dbx, null, 1, contactId);
  if (!s) return null;
  return rowOf(s, await context(dbx, [s], now), rules, now);
}

export async function isProspect(dbx: DbOrTx, contactId: string): Promise<boolean> {
  return (await dbx.select({ id: prospects.id }).from(prospects).where(eq(prospects.contactId, contactId)).limit(1)).length > 0;
}

/** The rest follow what outreach does (`stateOf`). */
const MARKABLE: readonly ProspectState[] = ["ready", "not_a_fit", "left_alone", "new"];

/**
 * Never held. Left alone is a stop: every enrolment of theirs ends, the address goes on the do-not-mail list and
 * Fennec is told.
 */
export async function markProspect(db: Db, by: User, via: Via, contactId: string, state: ProspectState): Promise<Refused | { state: ProspectState }> {
  if (!MARKABLE.includes(state)) return { error: PROSPECT_COPY.stateByTool };
  return db.transaction(async (tx) => {
    const [c] = await tx.select({ email: contacts.email }).from(contacts).where(eq(contacts.id, contactId));
    if (!c) return { error: PROSPECT_COPY.noProspect };
    const { id } = await ensureProspect(tx, contactId, via === "tool" ? "agent" : "person");
    await tx.update(prospects).set({ state, decidedBy: by.id, decidedAt: new Date(), updatedAt: new Date() }).where(eq(prospects.id, id));
    if (state === "left_alone") {
      await stopFor(tx, { contactId }, "opted_out", { userId: by.id, via }, {});
      await suppressAddresses(tx, [{ normalizedEmail: normalizeEmail(c.email), reason: "manual", source: "outreach", note: "Left alone in Outreach", by: by.id }]);
    }
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.prospect_marked", targetType: "prospect", targetId: id, meta: { state, via } });
    return { state };
  });
}

export async function setProspectFacts(
  db: Db,
  by: User,
  via: Via,
  contactId: string,
  facts: { region?: string | null; subscriber?: "corporate" | "individual" | "unknown"; publishedUrl?: string | null; soleTrader?: boolean | null },
): Promise<Refused | { set: string[] }> {
  if (facts.region != null && !/^[A-Z]{2}$/.test(facts.region)) return { error: PROSPECT_COPY.region };
  if (facts.publishedUrl != null && !/^https?:\/\/\S{1,1990}$/i.test(facts.publishedUrl)) return { error: PROSPECT_COPY.published };
  return db.transaction(async (tx) => {
    const [c] = await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, contactId));
    if (!c) return { error: PROSPECT_COPY.noProspect };
    const { id } = await ensureProspect(tx, contactId, via === "tool" ? "agent" : "person");
    const now = new Date();
    const set = {
      ...(facts.region !== undefined ? { region: facts.region, regionHow: facts.region ? ("person" as const) : null } : {}),
      ...(facts.subscriber !== undefined ? { subscriber: facts.subscriber, subscriberEvidence: { kind: "person" as const, ref: via, at: now.toISOString(), by: by.id } } : {}),
      ...(facts.publishedUrl !== undefined ? { publishedUrl: facts.publishedUrl } : {}),
      ...(facts.soleTrader !== undefined ? { soleTrader: facts.soleTrader } : {}),
    };
    await tx.update(prospects).set({ ...set, updatedAt: now }).where(eq(prospects.id, id));
    const keys = Object.keys(facts).filter((k) => (facts as Record<string, unknown>)[k] !== undefined);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.prospect_facts_set", targetType: "prospect", targetId: id, meta: { facts: keys.join(","), via } });
    return { set: keys };
  });
}
