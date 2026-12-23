import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { one, rows, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { loadTypeDefs } from "@/lib/core/defs";
import type { EvalEnv } from "@/lib/core/query/compile";
import type { Condition } from "@/lib/core/query/ast";
import type { Id, ObjectTypeDef, PrincipalKind, Role } from "@/lib/core/types";
import type { Actor } from "../actor";
import { covers, type AccessRule, type Audience, type PrincipalFacts, type RecordRule, type RuleAction, type Subject } from "./model";

/**
 * The rules as one reader sees them. Both forms of the decision (`canReadRecord` and
 * `recordReadPredicate`) read THIS object, so they cannot disagree about which rules apply.
 */
export interface ScopeRules {
  record: RecordRule[];
  /** Fields hidden from this reader → their object type. A link's rule covers its backlink too, and the reverse. */
  hidden: ReadonlyMap<Id, Id>;
  /** Fields this reader may see but not change. */
  readOnly: ReadonlySet<Id>;
  /** The bindings rule conditions see (`me`, `my_teams`, `today`, `now`), fixed for this scope. Null when no record rule applies. */
  env: EvalEnv | null;
  /** Definitions of the types `record` names (the yes/no form evaluates against them). */
  defs: ReadonlyMap<Id, ObjectTypeDef>;
  /** Changes whenever the rules applying to this reader change (live streams resync on it). */
  fingerprint: string;
  /** What decides which rules cover this reader (null for anyone no rule covers directly). */
  facts: PrincipalFacts | null;
  /** Client accounts named by key in `record`'s conditions, key to id. A key with no account is absent. */
  accounts: ReadonlyMap<string, Id>;
}

export const NO_RULES: ScopeRules = { record: [], hidden: new Map(), readOnly: new Set(), env: null, defs: new Map(), fingerprint: "", facts: null, accounts: new Map() };

/** Account keys a condition compares `client_account` with (ids need no lookup). */
function accountKeysIn(c: unknown, out: Set<string> = new Set()): Set<string> {
  if (Array.isArray(c)) c.forEach((x) => accountKeysIn(x, out));
  else if (c && typeof c === "object") {
    const o = c as Record<string, unknown>;
    if ((o.left as { attr?: unknown } | undefined)?.attr === "client_account") {
      for (const v of Array.isArray(o.right) ? o.right : [o.right]) if (typeof v === "string" && !isUuid(v)) out.add(v);
    }
    for (const v of Object.values(o)) if (v && typeof v === "object") accountKeysIn(v, out);
  }
  return out;
}

async function accountsFor(tx: Tx, workspaceId: Id, record: RecordRule[]): Promise<Map<string, Id>> {
  const keys = [...accountKeysIn(record.map((r) => r.condition))];
  if (!keys.length) return new Map();
  const r = await rows<{ key: string; id: Id }>(tx, sql`
    SELECT key, id FROM client_account WHERE workspace_id = ${workspaceId} AND key IN (SELECT jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb))`);
  return new Map(r.map((a) => [a.key, a.id]));
}

interface RuleRow {
  id: Id; key: string; kind: "record" | "field"; object_type_id: Id; board_id: Id | null; field_id: Id | null;
  actions: string[]; condition: Condition | null; effect: "hidden" | "read_only" | null;
  applies_to: string[] | null; except_subjects: string[];
}

export function ruleFromRow(r: RuleRow): AccessRule {
  const audience: Audience = { appliesTo: (r.applies_to as Subject[] | null) ?? null, except: (r.except_subjects ?? []) as Subject[] };
  if (r.kind === "field") return { id: r.id, key: r.key, kind: "field", objectTypeId: r.object_type_id, fieldId: r.field_id!, effect: r.effect!, audience };
  return {
    id: r.id, key: r.key, kind: "record", objectTypeId: r.object_type_id, boardId: r.board_id,
    actions: r.actions as RuleAction[], condition: r.condition!, audience,
  };
}

const ruleColumns = sql`id, key, kind, object_type_id, board_id, field_id, actions, condition, effect, applies_to, except_subjects`;

export async function liveRules(tx: Tx, workspaceId: Id): Promise<AccessRule[]> {
  const r = await rows<RuleRow>(tx, sql`SELECT ${ruleColumns} FROM access_rule WHERE workspace_id = ${workspaceId} AND archived_at IS NULL ORDER BY key`);
  return r.map(ruleFromRow);
}

/**
 * Link fields whose rules cover each other: each forward field and its backlinks, and theirs in turn, so a
 * rule on one backlink reaches every other backlink of the same edges. Each pair comes both ways round.
 */
async function linkPartners(tx: Tx, fieldIds: Id[]): Promise<Array<{ id: Id; object_type_id: Id; partner: Id }>> {
  const out: Array<{ id: Id; object_type_id: Id; partner: Id }> = [];
  const seen = new Set(fieldIds);
  for (let next = [...seen]; next.length;) {
    const arr = sql`ARRAY[${sql.join(next.map((f) => sql`${f}`), sql`, `)}]::uuid[]`;
    const found = await rows<{ id: Id; object_type_id: Id; partner: Id }>(tx, sql`
      SELECT f.id, f.object_type_id, (f.options->>'inverseOf')::uuid AS partner FROM field f
      WHERE f.dropped_at IS NULL AND (f.options->>'inverseOf') IS NOT NULL AND (f.options->>'inverseOf')::uuid = ANY(${arr})
      UNION ALL
      SELECT b.id, b.object_type_id, f.id FROM field f JOIN field b ON b.id = (f.options->>'inverseOf')::uuid
      WHERE f.id = ANY(${arr}) AND b.dropped_at IS NULL`);
    out.push(...found);
    next = [...new Set(found.map((p) => p.id).filter((id) => !seen.has(id)))];
    for (const id of next) seen.add(id);
  }
  return out;
}

async function fieldEffects(tx: Tx, rules: AccessRule[], who: PrincipalFacts[]): Promise<{ hidden: Map<Id, Id>; readOnly: Set<Id> }> {
  const hidden = new Map<Id, Id>();
  const readOnly = new Set<Id>();
  for (const r of rules) {
    if (r.kind !== "field" || !who.some((p) => covers(r.audience, p))) continue;
    if (r.effect === "hidden") hidden.set(r.fieldId, r.objectTypeId);
    else readOnly.add(r.fieldId);
  }
  // A link and its backlinks are the same edges seen from several sides: a rule on one covers them all.
  const family = await linkPartners(tx, [...hidden.keys(), ...readOnly]);
  for (let grew = true; grew;) {
    grew = false;
    for (const p of family) {
      if (hidden.has(p.partner) && !hidden.has(p.id)) { hidden.set(p.id, p.object_type_id); grew = true; }
      if (readOnly.has(p.partner) && !readOnly.has(p.id)) { readOnly.add(p.id); grew = true; }
    }
  }
  // A "changed by" column watching a hidden field is hidden with it.
  if (hidden.size) {
    const ids = sql`ARRAY[${sql.join([...hidden.keys()].map((id) => sql`${id}`), sql`, `)}]::text[]`;
    for (const w of await rows<{ id: Id; object_type_id: Id }>(tx, sql`
      SELECT id, object_type_id FROM field WHERE type = 'changed_by' AND dropped_at IS NULL AND options->'watch' ?| ${ids}`))
      hidden.set(w.id, w.object_type_id);
  }
  for (const id of hidden.keys()) readOnly.delete(id);
  return { hidden, readOnly };
}

/**
 * The portal may never show clients one of these (lib/portal/config.ts): clients see no more than staff
 * do.
 */
export async function fieldsHiddenFromMembers(tx: Tx, workspaceId: Id, rules?: AccessRule[]): Promise<Map<Id, string>> {
  const out = new Map<Id, string>();
  for (const r of rules ?? await liveRules(tx, workspaceId)) {
    if (r.kind !== "field" || r.effect !== "hidden" || out.has(r.fieldId)) continue;
    const bundles = (r.audience.appliesTo ?? []).filter((x) => x.startsWith("bundle:")).map((x) => [x.slice(7)]);
    if ([[], ...bundles].some((b) => covers(r.audience, { kind: "member", role: "member", bundleIds: new Set(b) }))) out.set(r.fieldId, r.key);
  }
  const family = await linkPartners(tx, [...out.keys()]);
  for (let grew = true; grew;) {
    grew = false;
    for (const p of family) if (!out.has(p.id) && out.has(p.partner)) { out.set(p.id, out.get(p.partner)!); grew = true; }
  }
  return out;
}

async function defsFor(tx: Tx, record: RecordRule[]): Promise<Map<Id, ObjectTypeDef>> {
  const out = new Map<Id, ObjectTypeDef>();
  for (const r of record) if (!out.has(r.objectTypeId)) out.set(r.objectTypeId, await loadTypeDefs(tx, r.objectTypeId));
  return out;
}

function todayIn(timezone: string, now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

const fingerprintOf = (record: RecordRule[], hidden: ReadonlyMap<Id, Id>, readOnly: ReadonlySet<Id>, bundles: Iterable<Id>) =>
  record.length || hidden.size || readOnly.size
    ? createHash("sha256").update(JSON.stringify([record.map((r) => [r.id, r.boardId, r.actions, r.condition]), [...hidden.keys()].sort(), [...readOnly].sort(), [...bundles].sort()])).digest("hex").slice(0, 32)
    : "";

/**
 * The rules covering a person (member, guest or agent). Everyone else is covered by none here; an
 * automation and a public reader are judged through someone else (`audienceRules`, lib/public/scope.ts).
 */
export async function loadScopeRules(tx: Tx, actor: Actor): Promise<ScopeRules> {
  const p = actor.principal;
  if (p.kind !== "member" && p.kind !== "guest" && p.kind !== "agent") return NO_RULES;
  const r = await one<{ tz: string | null; bundles: Id[]; rules: RuleRow[] }>(tx, sql`
    SELECT (SELECT timezone FROM workspace WHERE id = ${p.workspaceId}) AS tz,
      COALESCE((SELECT array_agg(m.bundle_id ORDER BY m.bundle_id) FROM role_bundle_member m JOIN role_bundle b ON b.id = m.bundle_id
                WHERE m.principal_id = ${p.id} AND b.archived_at IS NULL), '{}') AS bundles,
      COALESCE((SELECT json_agg(json_build_object('id', a.id, 'key', a.key, 'kind', a.kind, 'object_type_id', a.object_type_id,
                  'board_id', a.board_id, 'field_id', a.field_id, 'actions', a.actions, 'condition', a.condition, 'effect', a.effect,
                  'applies_to', a.applies_to, 'except_subjects', a.except_subjects) ORDER BY a.key)
                FROM access_rule a WHERE a.workspace_id = ${p.workspaceId} AND a.archived_at IS NULL), '[]') AS rules`);
  if (!r || !r.rules.length) return NO_RULES;
  const facts: PrincipalFacts = { kind: p.kind, role: p.role, bundleIds: new Set(r.bundles) };
  const all = r.rules.map(ruleFromRow);
  const record = all.filter((x): x is RecordRule => x.kind === "record" && covers(x.audience, facts));
  const { hidden, readOnly } = await fieldEffects(tx, all, [facts]);
  const now = new Date();
  const tz = r.tz ?? "Europe/London";
  return {
    record, hidden, readOnly,
    env: record.length ? { me: p.id, myTeams: actor.teamIds, today: todayIn(tz, now), now, timezone: tz } : null,
    defs: await defsFor(tx, record),
    fingerprint: fingerprintOf(record, hidden, readOnly, r.bundles),
    facts,
    accounts: await accountsFor(tx, p.workspaceId, record),
  };
}

export interface AudienceMember { id: Id; kind: PrincipalKind; role: Role | null; bundleIds: Id[] }

/**
 * An automation reads COMPUTED values through the audience of its scope boards, so:
 * - every field hidden from ANY of them hides values derived from it;
 * - a board where a read rule covers ANY of them is lost to its computed reads (rules are per person, so a
 * board-level answer can't say which records each reads).
 * Its own plain reads are untouched.
 */
export async function audienceRules(tx: Tx, all: AccessRule[], audience: AudienceMember[]): Promise<{ hidden: Map<Id, Id>; restrictedBoards: (boardId: Id, typeId: Id) => boolean; fingerprint: string }> {
  if (!all.length || !audience.length) return { hidden: new Map(), restrictedBoards: () => false, fingerprint: "" };
  const facts: PrincipalFacts[] = audience.map((a) => ({ kind: a.kind, role: a.role, bundleIds: new Set(a.bundleIds) }));
  const { hidden } = await fieldEffects(tx, all, facts);
  const reading = all.filter((x): x is RecordRule => x.kind === "record" && x.actions.includes("read") && facts.some((p) => covers(x.audience, p)));
  return {
    hidden,
    restrictedBoards: (boardId, typeId) => reading.some((x) => x.objectTypeId === typeId && (x.boardId === null || x.boardId === boardId)),
    fingerprint: fingerprintOf(reading, hidden, new Set(), []),
  };
}
