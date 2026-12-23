import { sql } from "drizzle-orm";
import { z } from "zod/v3";
import type { Actor } from "@/lib/access/actor";
import { loadTypeDefs } from "@/lib/core/defs";
import { DomainError, isDomainError } from "@/lib/core/errors";
import { fieldType, isComputed } from "@/lib/core/fields/registry";
import { validateCondition } from "@/lib/core/query/compile";
import { fieldsReadBy } from "@/lib/access/rules/decide";
import type { Condition } from "@/lib/core/query/ast";
import type { FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import { one, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import type { ConfigOp, OpOf } from "@/lib/changesets/ops";
import { validationError } from "@/lib/changesets/ops";
import type { Resolver } from "@/lib/changesets/execute";
import { mailboxKey, normalizeAddress } from "@/lib/principals/mailbox";

/**
 * Published only through change sets. A request pins the version it started on.
 * Kinds: `required` counts toward the step's minimum and its rejection declines; `optional` never counts
 * or declines; `comment_only` never votes. A step whose condition is false when reached is skipped.
 * `relevantFields` undeclared means every stored and link field OF THE TYPE AS IT IS AT THE TIME, except
 * status fields (so a workflow that moves the stage doesn't void its own votes) and computed ones.
 * `agentVoters` is the admin's explicit grant for machine votes.
 * An `email` approver's address is written here, never read from the record: whoever edits the record
 * would choose who approves it.
 */

const KEY_RE = /^[a-z][a-z0-9_]{0,62}$/;
const key = z.string().regex(KEY_RE, "invalid_key");
const ref = z.string().min(1).max(320);
const kind = z.enum(["required", "optional", "comment_only"]).default("required");

const approverTarget = z.discriminatedUnion("by", [
  z.object({ by: z.literal("user"), principal: ref }).strict(),
  z.object({ by: z.literal("team"), team: key }).strict(),
  z.object({ by: z.literal("role"), role: z.enum(["admin", "member"]) }).strict(),
  z.object({ by: z.literal("person_field"), field: key }).strict(),
  z.object({ by: z.literal("linked_person_field"), link: key, field: key }).strict(),
]);
const approver = z.discriminatedUnion("by", [
  z.object({ by: z.literal("user"), principal: ref, kind }).strict(),
  z.object({ by: z.literal("team"), team: key, kind }).strict(),
  z.object({ by: z.literal("role"), role: z.enum(["admin", "member"]), kind }).strict(),
  z.object({ by: z.literal("person_field"), field: key, kind }).strict(),
  z.object({ by: z.literal("linked_person_field"), link: key, field: key, kind }).strict(),
  // `field` is accepted only to be refused with its reason (resolveExternal).
  z.object({ by: z.literal("client"), kind }).strict(),
  z.object({ by: z.literal("email"), address: z.string().max(320).optional(), field: key.optional(), kind }).strict(),
]);

/** Business durations need a calendar: wall-clock units only. */
export const PolicyDuration = z.object({ amount: z.number().int().min(1).max(10_000), unit: z.enum(["minutes", "hours", "days"]) }).strict();
export type PolicyDurationT = z.infer<typeof PolicyDuration>;
export const durationMs = (d: PolicyDurationT) => d.amount * { minutes: 60_000, hours: 3_600_000, days: 86_400_000 }[d.unit];

const step = z.object({
  key,
  name: z.string().trim().min(1).max(200).optional(),
  approvers: z.array(approver).min(1).max(20),
  min: z.number().int().min(1).max(50).default(1),
  ordering: z.enum(["parallel", "sequential"]).default("parallel"),
  condition: z.unknown().optional(),
}).strict();

export const PolicyDefinition = z.object({
  steps: z.array(step).min(1).max(10),
  relevantFields: z.array(key).max(200).optional(),
  requesterField: key.optional(),
  timeout: PolicyDuration,
  remindAfter: PolicyDuration,
  escalateAfter: PolicyDuration,
  escalateTo: z.array(approverTarget).min(1).max(10),
  agentVoters: z.array(ref).max(20).default([]),
}).strict();

export type ApproverTarget = z.infer<typeof approverTarget>;
/** Stored form of an external approver: the record's account's contacts, or one address written in the policy. */
export type ExternalTarget = { by: "client" } | { by: "email"; address: string };
export type ApproverSpec = (ApproverTarget | ExternalTarget) & { kind: "required" | "optional" | "comment_only" };
export type ApproverKind = ApproverSpec["kind"];
export const isExternalTarget = (t: { by: string }): t is ExternalTarget => t.by === "client" || t.by === "email";
export const asksClients = (p: Pick<StoredPolicy, "steps">): boolean => p.steps.some((s) => s.approvers.some((a) => a.by === "client"));
/** Content leaves the organisation. */
export const asksOutsiders = (p: Pick<StoredPolicy, "steps">): boolean => p.steps.some((s) => s.approvers.some(isExternalTarget));

/**
 * `normalizeAddress` is the form stored and mailed, `mailboxKey` the identity compared. Shared with client
 * contacts, so a contact and a policy never judge one address differently.
 */
export { mailboxKey, normalizeAddress };
/** `user` / `agentVoters` hold principal ids, conditions hold stage/choice ids. */
export interface StoredPolicy {
  steps: Array<{ key: string; name: string; approvers: ApproverSpec[]; min: number; ordering: "parallel" | "sequential"; condition?: Condition }>;
  /** Absent = the default, resolved against the type when hashed (relevantFieldsOf). */
  relevantFields?: string[];
  requesterField?: string;
  timeout: PolicyDurationT;
  remindAfter: PolicyDurationT;
  escalateAfter: PolicyDurationT;
  escalateTo: ApproverTarget[];
  agentVoters: Id[];
}

const invalid = (m: string, details?: Record<string, unknown>) => new DomainError("validation", m, details);

function liveField(defs: ObjectTypeDef, k: string): FieldDef {
  const f = defs.fields.find((x) => x.key === k && !x.archivedAt);
  if (!f) throw invalid(`${defs.name} has no field "${k}".`);
  return f;
}
const isPerson = (f: FieldDef) => f.type === "person" || f.type === "people";
/**
 * A field hidden from the policy's author is unknown to them, so who is asked, or which steps run, never
 * answers what it holds.
 */
function seenField(r: Resolver, defs: ObjectTypeDef, k: string): FieldDef {
  const f = liveField(defs, k);
  if (r.hidesField(f.id)) throw invalid(`${defs.name} has no field "${k}".`);
  return f;
}

/** The declared ones, else every stored and link field but status and computed ones. */
export function relevantFieldsOf(defs: ObjectTypeDef, policy: Pick<StoredPolicy, "relevantFields">): FieldDef[] {
  const live = defs.fields.filter((f) => !f.archivedAt && fieldType(f.type).storage !== "none");
  if (policy.relevantFields) return policy.relevantFields.map((k) => live.find((f) => f.key === k)).filter((f): f is FieldDef => !!f);
  return live.filter((f) => !isComputed(f) && f.type !== "status");
}

/** By email, key or id. */
async function principalRef(tx: Tx, r: Resolver, ws: Id, ref: string): Promise<{ id: Id; kind: string }> {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref)) {
    const p = await one<{ id: Id; kind: string }>(tx, sql`SELECT id, kind FROM principal WHERE id = ${ref} AND workspace_id = ${ws} AND deactivated_at IS NULL`);
    // The form names people by id; the refusal doesn't print one.
    if (!p) throw invalid("That person or agent isn't active in this workspace any more.", { code: "unknown_reference" });
    return p;
  }
  return r.principal(ref);
}

async function resolveTarget(tx: Tx, r: Resolver, ws: Id, defs: ObjectTypeDef, a: ApproverTarget): Promise<ApproverTarget> {
  switch (a.by) {
    case "user": {
      const p = await principalRef(tx, r, ws, a.principal);
      if (p.kind !== "member" && p.kind !== "guest") throw invalid(`${a.principal} can't be an approver: only people can (agents vote only through agentVoters).`);
      return { by: "user", principal: p.id };
    }
    case "team": {
      if (!(await one(tx, sql`SELECT 1 FROM team WHERE workspace_id = ${ws} AND key = ${a.team} AND archived_at IS NULL`)))
        throw invalid(`There's no team "${a.team}".`);
      return a;
    }
    case "role": return a;
    case "person_field": {
      if (!isPerson(seenField(r, defs, a.field))) throw invalid(`"${a.field}" isn't a person field.`);
      return a;
    }
    case "linked_person_field": {
      const l = seenField(r, defs, a.link);
      if (fieldType(l.type).storage !== "link" || !l.options.targetObjectTypeId) throw invalid(`"${a.link}" isn't a link field.`);
      const target = await loadTypeDefs(tx, l.options.targetObjectTypeId);
      if (!isPerson(seenField(r, target, a.field))) throw invalid(`"${a.field}" isn't a person field of ${target.name}.`);
      return a;
    }
  }
}

/**
 * Never comment-only. The address is written in the policy: read from a field, whoever edits the record
 * could approve their own request from another mailbox, and a machine could pick who outside is sent the
 * record.
 */
function resolveExternal(t: { by: "client" } | { by: "email"; address?: string; field?: string }, k: ApproverKind): ExternalTarget {
  if (k === "comment_only") throw invalid("A client or email approver approves or rejects: make it required or optional.");
  if (t.by === "client") return { by: "client" };
  if (t.field !== undefined)
    throw invalid("An email approver's address is written in the policy, not read from the record: anyone who can edit the record could choose who approves it. For the record's own client, use a client approver.");
  if (t.address === undefined) throw invalid("An email approver needs an address.");
  const address = normalizeAddress(t.address);
  if (!address) throw invalid(`"${t.address}" isn't an email address.`);
  return { by: "email", address };
}

/** Issues are anchored under `definition`. */
export async function resolvePolicy(tx: Tx, r: Resolver, ws: Id, defs: ObjectTypeDef, input: unknown): Promise<StoredPolicy> {
  const parsed = PolicyDefinition.safeParse(input);
  if (!parsed.success)
    throw validationError(parsed.error.issues.map((i) => ({ path: ["definition", ...i.path], code: "schema", message: i.message })), "That approval policy isn't valid.");
  const d = parsed.data;
  const at = async <T>(path: Array<string | number>, fn: () => Promise<T> | T): Promise<T> => {
    try { return await fn(); } catch (e) {
      if (!isDomainError(e) || e.details?.issues) throw e;
      throw validationError([{ path: ["definition", ...path], code: (e.details?.code as string) ?? "invalid", message: e.message }]);
    }
  };
  const lookup = async () => {
    const m = new Map<Id, ObjectTypeDef>([[defs.id, defs]]);
    for (const f of defs.fields) {
      const t = f.options.targetObjectTypeId;
      if (t && !m.has(t)) m.set(t, await loadTypeDefs(tx, t));
    }
    return (id: Id) => m.get(id);
  };
  const lk = await lookup();
  const steps: StoredPolicy["steps"] = [];
  const seen = new Set<string>();
  for (const [i, s] of d.steps.entries()) {
    if (seen.has(s.key)) throw validationError([{ path: ["definition", "steps", i, "key"], code: "duplicate", message: `Two steps are called "${s.key}".` }]);
    seen.add(s.key);
    const approvers: ApproverSpec[] = [];
    for (const [j, a] of s.approvers.entries()) {
      const { kind: k, ...target } = a;
      const t = isExternalTarget(target)
        ? await at(["steps", i, "approvers", j], () => resolveExternal(target as Parameters<typeof resolveExternal>[0], k))
        : await at(["steps", i, "approvers", j], () => resolveTarget(tx, r, ws, defs, target as ApproverTarget));
      approvers.push({ ...t, kind: k } as ApproverSpec);
    }
    if (!approvers.some((a) => a.kind === "required"))
      throw validationError([{ path: ["definition", "steps", i, "approvers"], code: "no_required_approver", message: "Each step needs at least one required approver." }]);
    const condition = s.condition === undefined ? undefined
      : await at(["steps", i, "condition"], () => {
        // A step is decided when it is reached, with no triggering event, so an event predicate has nothing to
        // read: record values only.
        const c = validateCondition(s.condition, defs, "state", lk);
        for (const f of fieldsReadBy(c, defs, lk)) {
          if (r.hidesField(f.id)) throw invalid(`${f.defs.name} has no field "${f.defs.fields.find((x) => x.id === f.id)?.key ?? "?"}".`);
        }
        return c;
      });
    steps.push({ key: s.key, name: s.name ?? s.key, approvers, min: s.min, ordering: s.ordering, ...(condition ? { condition } : {}) });
  }
  const relevantFields = d.relevantFields
    ? await at(["relevantFields"], () => d.relevantFields!.map((k) => {
      const f = seenField(r, defs, k);
      if (fieldType(f.type).storage === "none") throw invalid(`${f.name} holds no value; it can't be approval-relevant.`);
      return f.key;
    }))
    : undefined;
  if (d.requesterField) await at(["requesterField"], () => { if (!isPerson(seenField(r, defs, d.requesterField!))) throw invalid(`"${d.requesterField}" isn't a person field.`); });
  const t = durationMs(d.timeout);
  if (durationMs(d.remindAfter) >= t) throw validationError([{ path: ["definition", "remindAfter"], code: "invalid", message: "The reminder must come before the timeout." }]);
  if (durationMs(d.escalateAfter) >= t) throw validationError([{ path: ["definition", "escalateAfter"], code: "invalid", message: "Escalation must come before the timeout." }]);
  const escalateTo: ApproverTarget[] = [];
  for (const [j, a] of d.escalateTo.entries()) escalateTo.push(await at(["escalateTo", j], () => resolveTarget(tx, r, ws, defs, a)));
  const agentVoters: Id[] = [];
  for (const [j, a] of d.agentVoters.entries()) {
    const p = await at(["agentVoters", j], () => principalRef(tx, r, ws, a));
    if (p.kind !== "agent") throw validationError([{ path: ["definition", "agentVoters", j], code: "invalid", message: `${a} isn't an agent.` }]);
    agentVoters.push(p.id);
  }
  return {
    steps, ...(relevantFields ? { relevantFields } : {}), ...(d.requesterField ? { requesterField: d.requesterField } : {}),
    timeout: d.timeout, remindAfter: d.remindAfter, escalateAfter: d.escalateAfter, escalateTo, agentVoters,
  };
}

export type ApprovalPolicyOp = OpOf<"create_approval_policy"> | OpOf<"update_approval_policy"> | OpOf<"archive_approval_policy"> | OpOf<"restore_approval_policy">;

export interface PolicyOpContext { tx: Tx; workspaceId: Id; system: Actor; appliedBy?: Id; proposal?: { id: Id; version: number } | null }

async function bumpRevision(tx: Tx, ws: Id): Promise<number> {
  const r = await one<{ rev: string }>(tx, sql`UPDATE workspace SET config_revision = config_revision + 1 WHERE id = ${ws} RETURNING config_revision::text AS rev`);
  return Number(r!.rev);
}

export async function policyByKey(tx: Tx, ws: Id, k: string, opts: { archived?: boolean } = {}) {
  const p = await one<{ id: Id; object_type_id: Id; current_version: number; archived: boolean; name: string }>(tx, sql`
    SELECT id, object_type_id, current_version, archived_at IS NOT NULL AS archived, name FROM approval_policy WHERE workspace_id = ${ws} AND key = ${k}`);
  if (!p || (p.archived && !opts.archived)) throw invalid(`There's no approval policy "${k}".`, { code: "unknown_reference" });
  return p;
}

async function insertVersion(o: PolicyOpContext, policyId: Id, version: number, def: StoredPolicy, revision: number): Promise<void> {
  await o.tx.execute(sql`
    INSERT INTO approval_policy_version (policy_id, version, definition, config_revision, published_by, proposal_id, proposal_version)
    VALUES (${policyId}, ${version}, ${JSON.stringify(def)}::jsonb, ${revision}, ${o.appliedBy ?? o.system.principal.id},
            ${o.proposal?.id ?? null}, ${o.proposal?.version ?? null})`);
}

export async function applyApprovalPolicyOp(o: PolicyOpContext, r: Resolver, op: ApprovalPolicyOp): Promise<void> {
  const { tx, workspaceId: ws } = o;
  switch (op.op) {
    case "create_approval_policy": {
      if (await one(tx, sql`SELECT 1 FROM approval_policy WHERE workspace_id = ${ws} AND key = ${op.key}`)) throw invalid(`There's already an approval policy "${op.key}".`);
      const defs = await r.type(op.objectType);
      const def = await resolvePolicy(tx, r, ws, defs, op.definition);
      const revision = await bumpRevision(tx, ws);
      const id = newId();
      await tx.execute(sql`
        INSERT INTO approval_policy (id, workspace_id, key, name, object_type_id, current_version)
        VALUES (${id}, ${ws}, ${op.key}, ${op.name}, ${defs.id}, 1)`);
      await insertVersion(o, id, 1, def, revision);
      return;
    }
    case "update_approval_policy": {
      const p = await policyByKey(tx, ws, op.key);
      const revision = await bumpRevision(tx, ws);
      if (op.set.name !== undefined) await tx.execute(sql`UPDATE approval_policy SET name = ${op.set.name} WHERE id = ${p.id}`);
      if (op.set.definition !== undefined) {
        const def = await resolvePolicy(tx, r, ws, await loadTypeDefs(tx, p.object_type_id), op.set.definition);
        // Past every version, not the current one: a portable import adds history versions above it.
        const next = (await one<{ v: number }>(tx, sql`SELECT max(version)::int + 1 AS v FROM approval_policy_version WHERE policy_id = ${p.id}`))!.v;
        await insertVersion(o, p.id, next, def, revision);
        await tx.execute(sql`UPDATE approval_policy SET current_version = ${next} WHERE id = ${p.id}`);
      }
      return;
    }
    case "archive_approval_policy":
    case "restore_approval_policy": {
      const p = await policyByKey(tx, ws, op.key, { archived: true });
      const archive = op.op === "archive_approval_policy";
      if (p.archived === archive) throw invalid(`${p.name} is already ${archive ? "archived" : "active"}.`);
      await bumpRevision(tx, ws);
      // Archiving stops NEW requests; open ones finish on their pinned version.
      await tx.execute(sql`UPDATE approval_policy SET archived_at = ${archive ? sql`now()` : sql`NULL`} WHERE id = ${p.id}`);
      return;
    }
  }
}

/**
 * Restoring a policy that asks clients or addresses re-opens that flow, so it is as machine-forbidden as
 * writing one. classify.ts can't see a stored definition, so proposals.ts asks here.
 */
export async function restoresOutsiderPolicy(tx: Tx, ws: Id, ops: ConfigOp[]): Promise<number[]> {
  const out: number[] = [];
  for (const [i, op] of ops.entries()) {
    if (op.op !== "restore_approval_policy") continue;
    const v = await one<{ definition: StoredPolicy }>(tx, sql`
      SELECT v.definition FROM approval_policy p JOIN approval_policy_version v ON v.policy_id = p.id AND v.version = p.current_version
      WHERE p.workspace_id = ${ws} AND p.key = ${op.key}`);
    if (v && asksOutsiders(v.definition)) out.push(i);
  }
  return out;
}

export async function loadPolicyVersion(tx: Tx, policyId: Id, version: number): Promise<StoredPolicy> {
  const v = await one<{ definition: StoredPolicy }>(tx, sql`SELECT definition FROM approval_policy_version WHERE policy_id = ${policyId} AND version = ${version}`);
  if (!v) throw new Error(`approval policy ${policyId} has no version ${version}`);
  return v.definition;
}
