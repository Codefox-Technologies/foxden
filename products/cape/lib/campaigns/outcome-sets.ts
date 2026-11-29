import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db, type DbOrTx, type Tx } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { campaigns, outcomeSets, outcomeSetVersions } from "@/lib/db/schema/campaigns";
import { outboundAttempts } from "@/lib/db/schema/outbound";
import { newId } from "@/lib/ids";
import { logAccess, type RequestMeta } from "@/lib/admin/access-log";
import { builtinByLogName, builtinFor, BUILTIN_SETS, callOutcomeSetOf, customLogName, outcomeCodes, type OutcomeSetRecord } from "./builtin";
import { rulesProblems, setProblems, type Problem } from "./validate";
import type { BuiltinOutcomeSet, CallOutcomeSet, CampaignState, OutcomeDirection, OutcomeSetDefinition, OutcomeSetDetail, OutcomeSetPatch, OutcomeSetPost, OutcomeSetSummary } from "./types";

/**
 * Plan 03 P7: outcome sets — which one a call's wrap-up takes, and the admin's side of them (Settings → Campaigns, stage 8b-2).
 *
 *  - **A call's set** (`callOutcomeSet`): an outbound call's is the version its attempt was dialled under
 *    (`outbound_attempts.outcome_set_id` / `_version`: a campaign's set, else the built-in outbound one); an inbound call's
 *    is the built-in inbound set. An edit after the dial never changes what the call's wrap-up takes.
 *  - **Admin**: the built-ins and this instance's own sets; a new set (a copy of another, or given in full) is version 1;
 *    an edit names the version it read and makes the next one, kept for good in `outcome_set_versions`; a set a campaign
 *    still uses can't be archived, and an edit that would leave a campaign's retry rules naming an outcome it no longer has
 *    is refused. The built-ins are never edited (the database refuses it too). Every change is access-logged.
 */
const recordOf = (row: { id: string; builtinKey: string | null; name: string; direction: string; version: number; definition: OutcomeSetDefinition }): OutcomeSetRecord =>
  ({ id: row.id, key: row.builtinKey as BuiltinOutcomeSet | null, name: row.name, direction: row.direction as OutcomeDirection, version: row.version,
    logName: row.builtinKey ?? customLogName(row.id, row.version), definition: row.definition });

/** A set at one version, as a call pinned to it reads it. */
export async function outcomeSetAt(q: DbOrTx, setId: string, version: number): Promise<OutcomeSetRecord | null> {
  const builtin = BUILTIN_SETS.find(s => s.id === setId && s.version === version);
  if (builtin) return builtin;
  const [row] = await q.select({ id: outcomeSets.id, builtinKey: outcomeSets.builtinKey, direction: outcomeSets.direction, name: outcomeSetVersions.name,
    version: outcomeSetVersions.version, definition: outcomeSetVersions.definition }).from(outcomeSetVersions)
    .innerJoin(outcomeSets, eq(outcomeSets.id, outcomeSetVersions.setId))
    .where(and(eq(outcomeSetVersions.setId, setId), eq(outcomeSetVersions.version, version)));
  return row ? recordOf(row) : null;
}

/** The set a call's wrap-up takes: the version its attempt was dialled under (outbound), else the built-in inbound set. */
export async function callOutcomeSet(q: DbOrTx, interaction: { id: string; direction: string }): Promise<OutcomeSetRecord> {
  if (interaction.direction !== "outbound") return builtinFor("inbound");
  const [a] = await q.select({ setId: outboundAttempts.outcomeSetId, version: outboundAttempts.outcomeSetVersion }).from(outboundAttempts)
    .where(eq(outboundAttempts.interactionId, interaction.id)).orderBy(desc(outboundAttempts.createdAt)).limit(1);
  return (a ? await outcomeSetAt(q, a.setId, a.version) : null) ?? builtinFor("outbound");
}

/** A set by the name the log wrote it under (`wrapup.recorded.outcomeSet`, `call_analyses.outcome_set`). */
export async function outcomeSetByLogName(q: DbOrTx, name: string): Promise<OutcomeSetRecord | null> {
  const builtin = builtinByLogName(name);
  if (builtin) return builtin;
  const m = /^(ocs_[A-Za-z0-9]{16})@v(\d+)$/.exec(name);
  return m ? outcomeSetAt(q, m[1], Number(m[2])) : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Admin

type Actor = { userId: string; meta: RequestMeta };
export type SetResult = { status: "ok"; set: OutcomeSetDetail } | { status: "not_found" } | { status: "invalid"; issues: Problem[] }
  | { status: "conflict"; code: "builtin" | "stale_version" | "in_use" | "archived" | "outcome_set_unavailable" | "name_taken" };

const visible = (tenantId: string) => or(isNull(outcomeSets.tenantId), eq(outcomeSets.tenantId, tenantId));

async function summaries(q: DbOrTx, tenantId: string, ids?: string[]): Promise<OutcomeSetSummary[]> {
  // 8b-2 review M1: `outcome_sets.id` written out — drizzle renders a lone table's column in a select field unqualified, which
  // inside the subquery would be the campaign's own id.
  const rows = await q.select({ s: outcomeSets, usedBy: sql<number>`(SELECT count(*)::int FROM campaigns c WHERE c.outcome_set_id = outcome_sets.id
      AND c.state <> 'archived' AND c.tenant_id = ${tenantId})` }).from(outcomeSets)
    .where(and(visible(tenantId), ...(ids ? [inArray(outcomeSets.id, ids)] : [])))
    .orderBy(sql`${outcomeSets.builtinKey} IS NULL`, outcomeSets.builtinKey, outcomeSets.name);
  return rows.map(({ s, usedBy }) => ({ id: s.id, name: s.name, direction: s.direction as OutcomeDirection, builtin: s.builtinKey as BuiltinOutcomeSet | null,
    version: s.version, outcomes: outcomeCodes(s.definition).length, archived: !!s.archivedAt, usedBy: Number(usedBy), updatedAt: s.updatedAt.toISOString() }));
}
export async function listOutcomeSets(tenantId: string): Promise<OutcomeSetSummary[]> { return summaries(db, tenantId); }

export async function outcomeSetDetail(q: DbOrTx, tenantId: string, id: string): Promise<OutcomeSetDetail | null> {
  const [summary] = await summaries(q, tenantId, [id]);
  if (!summary) return null;
  const [s] = await q.select().from(outcomeSets).where(eq(outcomeSets.id, id));
  const versions = await q.select({ version: outcomeSetVersions.version, createdAt: outcomeSetVersions.createdAt,
    by: sql<string | null>`COALESCE(NULLIF(${users.name}, ''), ${users.email})` }).from(outcomeSetVersions).leftJoin(users, eq(users.id, outcomeSetVersions.createdBy))
    .where(eq(outcomeSetVersions.setId, id)).orderBy(desc(outcomeSetVersions.version));
  const used = await q.select({ id: campaigns.id, name: campaigns.name, state: campaigns.state }).from(campaigns)
    .where(and(eq(campaigns.outcomeSetId, id), eq(campaigns.tenantId, tenantId))).orderBy(campaigns.name);
  return { ...summary, definition: s.definition, versions: versions.map(v => ({ version: v.version, createdAt: v.createdAt.toISOString(), createdBy: v.by })),
    campaigns: used.map(c => ({ ...c, state: c.state as CampaignState })) };
}

/** A set an admin may give a campaign: outbound, not archived, a built-in or this tenant's. */
export async function usableOutboundSet(q: DbOrTx, tenantId: string, id: string): Promise<OutcomeSetRecord | null> {
  const [s] = await q.select().from(outcomeSets).where(and(eq(outcomeSets.id, id), visible(tenantId)));
  if (!s || s.direction !== "outbound" || s.archivedAt) return null;
  return recordOf(s);
}

const prefixed = (problems: Problem[], prefix: string) => problems.map(p => ({ ...p, path: `${prefix}.${p.path}` }));

export async function createOutcomeSet(actor: Actor, tenantId: string, body: OutcomeSetPost): Promise<SetResult> {
  return db.transaction(async tx => {
    let definition = body.definition ?? null;
    if (!definition && body.fromSetId) {
      const [from] = await tx.select().from(outcomeSets).where(and(eq(outcomeSets.id, body.fromSetId), visible(tenantId)));
      if (!from || from.direction !== "outbound") return { status: "conflict", code: "outcome_set_unavailable" } as const;
      definition = from.definition;
    }
    if (!definition) return { status: "invalid", issues: [{ path: "definition", message: "Give the outcomes, or a set to copy." }] as Problem[] } as const;
    const problems = prefixed(setProblems(definition, "outbound"), "definition");
    if (problems.length) return { status: "invalid", issues: problems } as const;
    if (await nameTaken(tx, tenantId, body.name, null)) return { status: "invalid", issues: [{ path: "name", message: "Another set already has that name." }] as Problem[] } as const;
    const id = newId("ocs");
    await tx.insert(outcomeSets).values({ id, tenantId, name: body.name, direction: "outbound", version: 1, definition, createdBy: actor.userId, updatedBy: actor.userId });
    await tx.insert(outcomeSetVersions).values({ setId: id, version: 1, name: body.name, definition, createdBy: actor.userId });
    await logAccess(tx, { userId: actor.userId, action: "admin.outcome_set.create", subject: `outcome_set:${id}`, meta: actor.meta,
      detail: { name: body.name, fromSetId: body.definition ? null : body.fromSetId ?? null, outcomes: outcomeCodes(definition) } });
    return { status: "ok", set: (await outcomeSetDetail(tx, tenantId, id))! } as const;
  });
}

async function nameTaken(tx: Tx, tenantId: string, name: string, except: string | null): Promise<boolean> {
  const [row] = await tx.execute(sql`SELECT 1 FROM outcome_sets WHERE tenant_id = ${tenantId} AND lower(name) = lower(${name}) AND archived_at IS NULL
    AND id IS DISTINCT FROM ${except} LIMIT 1`);
  return !!row;
}

export async function updateOutcomeSet(actor: Actor, tenantId: string, id: string, body: OutcomeSetPatch): Promise<SetResult> {
  return db.transaction(async tx => {
    const [s] = await tx.select().from(outcomeSets).where(and(eq(outcomeSets.id, id), visible(tenantId))).for("update");
    if (!s) return { status: "not_found" } as const;
    if (s.builtinKey) return { status: "conflict", code: "builtin" } as const;
    if (s.version !== body.version) return { status: "conflict", code: "stale_version" } as const;
    if (s.archivedAt && body.archived !== false) return { status: "conflict", code: "archived" } as const;
    // 8b-1 review fixes (M4): brought back under a name another set took meanwhile is a conflict to resolve, not the unique index's 500.
    if (s.archivedAt && body.archived === false && await nameTaken(tx, tenantId, body.name ?? s.name, id)) return { status: "conflict", code: "name_taken" } as const;
    const users_ = await tx.select({ id: campaigns.id, name: campaigns.name, rules: campaigns.retryRules }).from(campaigns)
      .where(and(eq(campaigns.outcomeSetId, id), sql`${campaigns.state} <> 'archived'`));
    if (body.archived === true && users_.length) return { status: "conflict", code: "in_use" } as const;
    // 0092: nor while Settings → Calling gives it to calls outside a campaign.
    if (body.archived === true && (await tx.execute(sql`SELECT 1 FROM outbound_settings WHERE outcome_set_id = ${id} LIMIT 1`)).length)
      return { status: "conflict", code: "in_use" } as const;
    const definition = body.definition ?? s.definition;
    if (body.definition) {
      const problems = prefixed(setProblems(definition, "outbound"), "definition");
      // A campaign that uses the set must still be able to read its rules against it.
      for (const c of users_) for (const p of rulesProblems(c.rules, definition))
        problems.push({ path: "definition", message: `Campaign “${c.name}”: ${p.message} (${p.path})` });
      if (problems.length) return { status: "invalid", issues: problems } as const;
    }
    const name = body.name ?? s.name;
    if (body.name && await nameTaken(tx, tenantId, name, id)) return { status: "invalid", issues: [{ path: "name", message: "Another set already has that name." }] as Problem[] } as const;
    const version = s.version + 1;
    await tx.insert(outcomeSetVersions).values({ setId: id, version, name, definition, createdBy: actor.userId });
    await tx.update(outcomeSets).set({ name, definition, version, updatedBy: actor.userId, updatedAt: sql`clock_timestamp()`,
      ...(body.archived === true ? { archivedAt: sql`clock_timestamp()`, archivedBy: actor.userId } : body.archived === false ? { archivedAt: null, archivedBy: null } : {}) })
      .where(eq(outcomeSets.id, id));
    await logAccess(tx, { userId: actor.userId, action: "admin.outcome_set.update", subject: `outcome_set:${id}`, meta: actor.meta,
      detail: { version, name: body.name ?? null, definition: !!body.definition, archived: body.archived ?? null } });
    return { status: "ok", set: (await outcomeSetDetail(tx, tenantId, id))! } as const;
  });
}

/** The set a call's wrap-up takes, for an agent who had a leg on it — or null (not her call). */
export async function callOutcomeSetFor(userId: string, interactionId: string): Promise<CallOutcomeSet | null> {
  const [call] = await db.execute<{ id: string; direction: string }>(sql`SELECT i.id, i.direction FROM interactions i WHERE i.id = ${interactionId}
    AND EXISTS (SELECT 1 FROM legs l JOIN agent_sessions s ON s.id = l.agent_session_id WHERE l.interaction_id = i.id AND l.role = 'agent' AND s.user_id = ${userId})`);
  return call ? callOutcomeSetOf(await callOutcomeSet(db, call)) : null;
}
