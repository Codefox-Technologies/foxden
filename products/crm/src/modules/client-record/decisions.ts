import { and, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { DECISION_SCOPES, companies, deals, decisions, optionListItems, users, type DecisionScope } from "@/db/schema";
import { toSlug } from "@/common/slug";
import { writeAudit } from "@/modules/activities/service";
import { offeredKeys } from "@/modules/settings/option-lists";
import type { Actor } from "./documents";
import { RecordError } from "./errors";
import { FALLBACK_TOPIC } from "./vocabulary";

/**
 * Decisions on a client's record: what a person decided that no fact settles, in their words,
 * with its reason, scope and where it was said.
 *
 * - **Only a person decides.** `decidedBy` is a member (their user id, name or
 *   sign-in address) or the name of someone outside the workspace; an agent
 *   identity (`users.kind = 'agent'`, provisioned by Codefox Admin, migration
 *   0088) is refused. An agent may record a decision on a person's behalf: it
 *   is then `recordedBy`.
 * - **A later decision replaces the earlier one** on the same topic, record
 *   and scope: the earlier is kept, with `superseded_by`. The record is the
 *   deal for a deal decision, the company for a company one, and the whole
 *   whole of `global` for a global one, which applies to every client. A topic
 *   whose role is cumulative (shipped: scope, terms, messaging, technical,
 *   other) keeps every decision standing, and `supersedes` names the ones a
 *   decision replaces on any topic.
 * - **A deal reads its company's and the global** decisions beside its own.
 * - **Current means `superseded_at` is unset.** A decision is no longer
 *   current once a later one replaced it (`superseded_by` names it) or its
 *   deal was deleted (the migration's trigger retires it with the deal).
 *   Both are kept and read with `includeSuperseded`.
 */

const isScope = (v: string): v is DecisionScope => (DECISION_SCOPES as readonly string[]).includes(v);

/** The topics, as this instance offers them; refused off the list. Absent is `other`. */
async function offeredTopics(db: DbOrTx, raw: readonly string[] | null | undefined): Promise<string[]> {
  const typed = (raw ?? []).map((t) => toSlug(String(t))).filter(Boolean);
  const topics = [...new Set(typed.length > 0 ? typed : [FALLBACK_TOPIC])];
  if (topics.length > 10) throw new RecordError("A decision has at most ten topics.");
  const decisionTopics = await offeredKeys(db, "decision_topic");
  const off = topics.filter((t) => !decisionTopics.includes(t));
  if (off.length > 0) {
    throw new RecordError(
      `${off.map((t) => `“${t}”`).join(", ")} ${off.length === 1 ? "is not a decision topic" : "are not decision topics"} here. Topics: ${decisionTopics.join(", ")} (list_picklists decision_topic).`,
    );
  }
  return topics;
}

/** Which of these topics stand together: those whose option has the `cumulative` role, archived or not. */
async function cumulativeTopics(db: DbOrTx, topics: readonly string[]): Promise<Set<string>> {
  if (topics.length === 0) return new Set();
  const rows = await db
    .select({ key: optionListItems.key })
    .from(optionListItems)
    .where(and(eq(optionListItems.list, "decision_topic"), eq(optionListItems.role, "cumulative"), inArray(optionListItems.key, [...topics])));
  return new Set(rows.map((r) => r.key));
}

/**
 * Who decided, as a person: a member by id, sign-in address or name (linked),
 * else a name for someone outside the workspace (kept as given). An agent
 * identity, however it is named, is refused.
 */
async function decider(db: DbOrTx, raw: string): Promise<{ userId: string | null; name: string }> {
  const given = raw.trim();
  if (!given) throw new RecordError("Say who decided: a member's user id or name, or the name of someone outside the workspace.");
  if (given.length > 200) throw new RecordError("decidedBy is at most 200 characters.");
  const agentRefusal = (name: string) =>
    new RecordError(
      `${name} is an agent identity, and only a person can decide. Record who decided (a member's user id or name, or the name of someone outside the workspace); an agent may record the decision on their behalf.`,
    );
  // Any id list_users gives, whatever its shape, before a name is guessed at.
  const [byId] = await db.select({ id: users.id, name: users.name, kind: users.kind }).from(users).where(eq(users.id, given)).limit(1);
  if (byId) {
    if (byId.kind === "agent") throw agentRefusal(byId.name);
    return { userId: byId.id, name: byId.name };
  }
  if (/^usr_[^\s@]+$/.test(given)) throw new RecordError(`No member has the id ${given}: list_users gives the ids.`);
  const lowered = given.toLowerCase();
  const matches = await db
    .select({ id: users.id, name: users.name, kind: users.kind })
    .from(users)
    .where(or(sql`lower(${users.email}) = ${lowered}`, sql`lower(btrim(${users.name})) = ${lowered}`));
  if (matches.some((u) => u.kind === "agent")) throw agentRefusal(given);
  const people = matches.filter((u) => u.kind === "person");
  // One member by that name or address is them; two with one name are nobody in particular.
  if (people.length === 1) return { userId: people[0]!.id, name: people[0]!.name };
  return { userId: null, name: given };
}

/** How far ahead of now a decision may be dated. */
const FUTURE_SLACK_MS = 5 * 60 * 1000;

/** The condition picking one record's current decisions of this scope. */
function sameRecord(scope: DecisionScope, companyId: string, dealId: string | null): SQL {
  if (scope === "global") return eq(decisions.scope, "global");
  if (scope === "company") return and(eq(decisions.scope, "company"), eq(decisions.companyId, companyId))!;
  return and(eq(decisions.scope, "deal"), eq(decisions.dealId, dealId!))!;
}

interface RecordDecisionInput {
  topics?: readonly string[] | null;
  decision: string;
  decidedBy: string;
  companyId?: string | null;
  dealId?: string | null;
  scope?: string | null;
  reason?: string | null;
  decidedAt?: string | null;
  source?: string | null;
  /** Decisions this one replaces whatever their topics, on the same record and scope. */
  supersedes?: readonly string[] | null;
}

interface RecordDecisionResult {
  id: string;
  /** The decisions this one replaced, kept with superseded_by. */
  superseded: string[];
  /** Set when a decision already recorded is later than this one on a topic: this one is history from the start. */
  supersededBy?: string;
  topics: string[];
  scope: DecisionScope;
  decidedBy: string;
  decidedByUserId: string | null;
}

/** Record one decision, and replace what it replaces. In the caller's transaction. */
export async function recordDecision(tx: DbOrTx, actor: Actor, input: RecordDecisionInput): Promise<RecordDecisionResult> {
  const text = input.decision?.trim();
  if (!text) throw new RecordError("Write the decision, in the words it was made in.");
  if (text.length > 4000) throw new RecordError("A decision is at most 4,000 characters.");
  const reason = input.reason?.trim() || null;
  if (reason && reason.length > 4000) throw new RecordError("A reason is at most 4,000 characters.");
  const source = input.source?.trim() || null;
  if (source && source.length > 1000) throw new RecordError("A source is at most 1,000 characters.");

  let companyId = input.companyId?.trim() || null;
  const dealId = input.dealId?.trim() || null;
  if (!companyId && !dealId) throw new RecordError("Name the companyId or the dealId the decision is about.");
  if (dealId) {
    const [deal] = await tx.select({ id: deals.id, companyId: deals.companyId }).from(deals).where(eq(deals.id, dealId)).limit(1);
    if (!deal) throw new RecordError(`No deal has the id ${dealId}: list_deals gives the ids.`);
    if (!deal.companyId) throw new RecordError("That deal has no company, and a decision is kept on the client's company: give the deal its company first.");
    if (companyId && companyId !== deal.companyId) throw new RecordError(`That deal belongs to ${deal.companyId}, not ${companyId}.`);
    companyId = deal.companyId;
  } else {
    const [company] = await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId!)).limit(1);
    if (!company) throw new RecordError(`No company has the id ${companyId}: list_companies gives the ids.`);
  }

  const scope = input.scope?.trim() || (dealId ? "deal" : "company");
  if (!isScope(scope)) throw new RecordError(`The scope is one of ${DECISION_SCOPES.join(", ")}.`);
  if (scope === "deal" && !dealId) throw new RecordError("A deal decision needs the dealId.");

  const topics = await offeredTopics(tx, input.topics);
  const who = await decider(tx, input.decidedBy);
  let decidedAt = new Date();
  if (input.decidedAt?.trim()) {
    decidedAt = new Date(input.decidedAt);
    if (Number.isNaN(decidedAt.getTime())) throw new RecordError(`“${input.decidedAt}” is not a date and time: send ISO 8601, e.g. 2026-10-21T09:30:00Z.`);
    if (decidedAt.getTime() > Date.now() + FUTURE_SLACK_MS) throw new RecordError("decidedAt is in the future: record a decision once it has been made.");
  }

  // One record's decisions are replaced one writer at a time, so two decisions
  // on one topic recorded at once cannot both stay current.
  const recordKey = scope === "global" ? "global" : scope === "company" ? companyId! : dealId!;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`decisions:${scope}:${recordKey}`}))`);

  const replacing = await cumulativeTopics(tx, topics);
  const single = topics.filter((t) => !replacing.has(t));
  const current = await tx
    .select({ id: decisions.id, topics: decisions.topics, decidedAt: decisions.decidedAt })
    .from(decisions)
    .where(and(sameRecord(scope, companyId!, dealId), isNull(decisions.supersededAt)));
  const named = new Set((input.supersedes ?? []).map((id) => id.trim()).filter(Boolean));
  for (const id of named) {
    if (!current.some((d) => d.id === id)) {
      throw new RecordError(`${id} is not a current ${scope} decision on this record, so this one cannot replace it (list_decisions gives the ids).`);
    }
  }
  const overlapping = current.filter((d) => named.has(d.id) || d.topics.some((t) => single.includes(t)));
  const earlier = overlapping.filter((d) => named.has(d.id) || d.decidedAt.getTime() <= decidedAt.getTime());
  const later = overlapping
    .filter((d) => !named.has(d.id) && d.decidedAt.getTime() > decidedAt.getTime())
    .sort((a, b) => b.decidedAt.getTime() - a.decidedAt.getTime());

  const id = newId("dcn");
  const now = new Date();
  const supersededBy = later[0]?.id;
  await tx.insert(decisions).values({
    id,
    companyId: companyId!,
    dealId,
    scope,
    topics,
    decision: text,
    reason,
    decidedByUserId: who.userId,
    decidedByName: who.name,
    decidedAt,
    source,
    recordedBy: actor.userId,
    supersededBy: supersededBy ?? null,
    supersededAt: supersededBy ? now : null,
  });
  if (earlier.length > 0) {
    await tx
      .update(decisions)
      .set({ supersededBy: id, supersededAt: now })
      .where(inArray(decisions.id, earlier.map((d) => d.id)));
  }
  await writeAudit(tx, {
    actorUserId: actor.userId,
    action: "decision.recorded",
    entityType: "decision",
    entityId: id,
    after: { companyId, dealId, scope, topics, decidedBy: who.name, decidedByUserId: who.userId, decidedAt: decidedAt.toISOString(), superseded: earlier.map((d) => d.id), supersededBy: supersededBy ?? null },
  });
  return {
    id,
    superseded: earlier.map((d) => d.id),
    ...(supersededBy ? { supersededBy } : {}),
    topics,
    scope,
    decidedBy: who.name,
    decidedByUserId: who.userId,
  };
}

interface ListDecisionsInput {
  companyId?: string | null;
  dealId?: string | null;
  scope?: string | null;
  topic?: string | null;
  includeSuperseded?: boolean | null;
  limit?: number | null;
  offset?: number | null;
}

/**
 * The decisions that apply to a record, newest first. A deal's are its own,
 * its company's and the global ones; a company's are everything recorded on
 * it (its deals' too) and the global ones; with neither and scope global, the
 * global ones alone. Replaced or retired ones only when asked. Paged: `total`
 * is every one that matches, so a long list is read to its end by raising
 * `offset` (the risk review: it stopped at 500, silently).
 */
export async function listDecisions(db: DbOrTx, input: ListDecisionsInput) {
  const companyId = input.companyId?.trim() || null;
  const dealId = input.dealId?.trim() || null;
  const scope = input.scope?.trim() || null;
  if (scope && !isScope(scope)) throw new RecordError(`The scope is one of ${DECISION_SCOPES.join(", ")}.`);

  let applies: SQL;
  if (dealId) {
    const [deal] = await db.select({ companyId: deals.companyId }).from(deals).where(eq(deals.id, dealId)).limit(1);
    if (!deal) throw new RecordError(`No deal has the id ${dealId}: list_deals gives the ids.`);
    applies = or(
      and(eq(decisions.scope, "deal"), eq(decisions.dealId, dealId)),
      deal.companyId ? and(eq(decisions.scope, "company"), eq(decisions.companyId, deal.companyId)) : undefined,
      eq(decisions.scope, "global"),
    )!;
  } else if (companyId) {
    applies = or(eq(decisions.companyId, companyId), eq(decisions.scope, "global"))!;
  } else if (scope === "global") {
    applies = eq(decisions.scope, "global");
  } else {
    throw new RecordError("Name a companyId or a dealId, or ask for scope global alone.");
  }
  const conditions: Array<SQL | undefined> = [applies];
  if (scope) conditions.push(eq(decisions.scope, scope as DecisionScope));
  if (input.topic?.trim()) conditions.push(sql`${toSlug(input.topic)} = ANY(${decisions.topics})`);
  if (!input.includeSuperseded) conditions.push(isNull(decisions.supersededAt));
  const where = and(...conditions);
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 500);
  const offset = Math.max(input.offset ?? 0, 0);

  const [rows, [counted]] = await Promise.all([
    db
      .select({
        id: decisions.id,
        companyId: decisions.companyId,
        dealId: decisions.dealId,
        scope: decisions.scope,
        topics: decisions.topics,
        decision: decisions.decision,
        reason: decisions.reason,
        decidedBy: decisions.decidedByName,
        decidedByUserId: decisions.decidedByUserId,
        decidedAt: decisions.decidedAt,
        source: decisions.source,
        recordedBy: decisions.recordedBy,
        recordedByName: users.name,
        supersededBy: decisions.supersededBy,
        supersededAt: decisions.supersededAt,
        createdAt: decisions.createdAt,
      })
      .from(decisions)
      .leftJoin(users, eq(users.id, decisions.recordedBy))
      .where(where)
      .orderBy(desc(decisions.decidedAt), desc(decisions.createdAt), desc(decisions.id))
      .limit(limit)
      .offset(offset),
    db.select({ n: sql<number>`count(*)::int` }).from(decisions).where(where),
  ]);
  return { rows, total: counted?.n ?? 0 };
}

/**
 * After a company merge, one record can hold two current decisions on a topic
 * that takes one at a time: the two companies' decisions are on one now. The
 * latest on each such topic stays and replaces the others, which are kept, as
 * `recordDecision` would have done had they been recorded that way (,
 * the risk review). Returns the ids replaced.
 */
export async function settleDecisions(tx: DbOrTx, record: { scope: DecisionScope; companyId?: string | null; dealId?: string | null }): Promise<string[]> {
  if (record.scope === "company" && !record.companyId) return [];
  if (record.scope === "deal" && !record.dealId) return [];
  const current = await tx
    .select({ id: decisions.id, topics: decisions.topics, decidedAt: decisions.decidedAt })
    .from(decisions)
    .where(and(sameRecord(record.scope, record.companyId ?? "", record.dealId ?? null), isNull(decisions.supersededAt)))
    .orderBy(desc(decisions.decidedAt), desc(decisions.createdAt));
  if (current.length < 2) return [];
  const cumulative = await cumulativeTopics(tx, [...new Set(current.flatMap((d) => d.topics))]);
  const holder = new Map<string, string>();
  const replaced: Array<{ id: string; by: string }> = [];
  for (const d of current) {
    const single = d.topics.filter((t) => !cumulative.has(t));
    const by = single.map((t) => holder.get(t)).find(Boolean);
    if (by) {
      replaced.push({ id: d.id, by });
      continue;
    }
    for (const t of single) holder.set(t, d.id);
  }
  const now = new Date();
  for (const { id, by } of replaced) {
    await tx.update(decisions).set({ supersededBy: by, supersededAt: now }).where(eq(decisions.id, id));
  }
  return replaced.map((r) => r.id);
}
