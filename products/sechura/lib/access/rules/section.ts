import { sql } from "drizzle-orm";
import { z } from "zod/v3";
import { ConfigOpSchema, type ConfigOp } from "@/lib/changesets/ops";
import { mapCondition, type RefMapper } from "@/lib/config/entity-refs";
import type { SectionIO } from "@/lib/config/section-io";
import type { WorkspaceSection } from "@/lib/config/workspace-file";
import type { Id } from "@/lib/core/types";
import { rows } from "@/lib/db/tx";
import { WRITE_ACTIONS } from "./model";

/**
 * The workspace file's sections for bundles and rules. A bundle's members and capabilities are role
 * grants, so a file that sets them is applied only by people in the app (classify.ts).
 * A rule the reader can't see is left out, so their own import never archives it.
 */
const opShape = (name: string) => {
  const o = ConfigOpSchema.optionsMap.get(name);
  if (!o) throw new Error(`no ${name} operation`);
  return (o as unknown as z.AnyZodObject).omit({ op: true });
};

const person = z.object({ $person: z.string().trim().min(3).max(320) }).strict();

const BundleEntry = opShape("create_role_bundle").omit({ members: true })
  .extend({ members: z.array(person).max(2000).optional(), archived: z.boolean().optional() }).strict();
const RuleEntry = z.discriminatedUnion("kind", [
  opShape("create_record_rule").extend({ kind: z.literal("record"), archived: z.boolean().optional() }).strict(),
  opShape("create_field_rule").extend({ kind: z.literal("field"), archived: z.boolean().optional() }).strict(),
]);

type Bundle = { key: string; name: string; capabilities?: string[] | null; members?: Array<{ $person: string }>; archived?: boolean };
type Rule = {
  kind: "record" | "field"; key: string; objectType: string; board?: string; field?: string; actions?: string[]; condition?: unknown;
  access?: string; appliesTo?: "everyone" | string[]; except?: string[]; description?: string; archived?: boolean;
};

/**
 * Where these operations sit among a change set's (lib/config/plan.ts): after fields, stages and boards,
 * before automations.
 */
const PHASE = { bundle: 77, rule: 78, archiveRule: 88, archiveBundle: 89 } as const;

const sorted = (xs: readonly string[] | undefined) => [...new Set(xs ?? [])].sort();
const op = (x: Record<string, unknown>): ConfigOp => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined)) as unknown as ConfigOp;
const life = (archived: boolean) => (archived ? { archived: true } : {});

const mapSubjects = <T extends string[] | "everyone" | undefined>(xs: T, f: RefMapper, where: string): T =>
  (Array.isArray(xs) ? xs.map((x, i) => (x.startsWith("bundle:") ? `bundle:${f("roleBundle", x.slice(7), `${where}[${i}]`)}` : x)) : xs) as T;

const bundlesIO: SectionIO<Bundle[]> = {
  kinds: ["roleBundle"],
  keyKind: "roleBundle",
  mapRefs: (list, f) => list.map((b) => ({ ...b, key: f("roleBundle", b.key, `roleBundles.${b.key}`) })),

  async read(tx, ws, ctx) {
    const r = await rows<{ key: string; name: string; capabilities: string[] | null; archived: boolean; members: string[] }>(tx, sql`
      SELECT b.key, b.name, b.capabilities, b.archived_at IS NOT NULL AS archived,
        COALESCE((SELECT array_agg(lower(p.email) ORDER BY lower(p.email)) FROM role_bundle_member m JOIN principal p ON p.id = m.principal_id
                  WHERE m.bundle_id = b.id AND p.kind = 'member' AND p.deactivated_at IS NULL AND p.email IS NOT NULL), '{}') AS members
      FROM role_bundle b WHERE b.workspace_id = ${ws} AND (${ctx.includeArchived} OR b.archived_at IS NULL) ORDER BY b.key`);
    return r.map((b) => ({
      key: b.key, name: b.name, ...(b.capabilities ? { capabilities: sorted(b.capabilities) } : {}),
      members: b.members.map((e) => ({ $person: e })), ...life(b.archived),
    }));
  },

  entities: (list) => list.map((b) => ({
    kind: "roleBundle", path: `roleBundle:${b.key}`, ref: { key: b.key },
    props: {
      name: b.name, capabilities: b.capabilities ? sorted(b.capabilities) : null,
      members: sorted((b.members ?? []).map((m) => m.$person.trim().toLowerCase())).map((e) => ({ $person: e })),
      archived: b.archived ?? false,
    },
  })),

  plan(u) {
    const key = u.ref.key;
    const p = u.next.props;
    switch (u.change) {
      case "create":
        return [
          { op: op({ op: "create_role_bundle", key, name: p.name, capabilities: p.capabilities ?? undefined, members: p.members }), phase: PHASE.bundle },
          ...(p.archived ? [{ op: op({ op: "archive_role_bundle", key }), phase: PHASE.archiveBundle }] : []),
        ];
      case "set":
        if (!["name", "capabilities", "members"].includes(u.prop!)) return `No operation changes a role bundle's ${u.prop}.`;
        return [{ op: op({ op: "update_role_bundle", key, set: { [u.prop!]: u.value } }), phase: PHASE.bundle }];
      case "archive":
        return [{ op: op({ op: "archive_role_bundle", key }), phase: PHASE.archiveBundle }];
      case "restore": {
        const set = Object.fromEntries(Object.entries(u.with ?? {}).filter(([k]) => ["name", "capabilities", "members"].includes(k)));
        return [
          { op: op({ op: "restore_role_bundle", key }), phase: PHASE.bundle },
          ...(Object.keys(set).length ? [{ op: op({ op: "update_role_bundle", key, set }), phase: PHASE.bundle }] : []),
        ];
      }
    }
  },
};

const ROLE_NAMES: Record<string, string> = { "role:admin": "admins", "role:member": "members", "kind:guest": "guests", "kind:agent": "agents" };

/** `write` stands for every write action: the stored list is the expanded one, so a hand-written file compares equal. */
const actionsOf = (xs: readonly string[] | undefined) => sorted((xs ?? []).flatMap((a) => (a === "write" ? [...WRITE_ACTIONS] : [a])));

function fieldKeysIn(c: unknown, out: Set<string> = new Set()): Set<string> {
  if (Array.isArray(c)) c.forEach((x) => fieldKeysIn(x, out));
  else if (c && typeof c === "object") {
    const o = c as Record<string, unknown>;
    const left = o.left as { field?: unknown } | undefined;
    if (left && typeof left === "object" && typeof left.field === "string") out.add(left.field);
    for (const [k, v] of Object.entries(o)) if (k !== "left") fieldKeysIn(v, out);
  }
  return out;
}

const RULE_PROPS = ["board", "actions", "condition", "access", "appliesTo", "except", "description"];

const rulesIO: SectionIO<Rule[]> = {
  kinds: ["accessRule"],
  keyKind: "accessRule",
  mapRefs: (list, f) => list.map((r) => {
    const at = `accessRules.${r.key}`;
    return {
      ...r, key: f("accessRule", r.key, at), objectType: f("type", r.objectType, `${at}.objectType`),
      ...(r.board ? { board: f("board", r.board, `${at}.board`) } : {}),
      ...(r.appliesTo !== undefined ? { appliesTo: mapSubjects(r.appliesTo, f, `${at}.appliesTo`) } : {}),
      ...(r.except !== undefined ? { except: mapSubjects(r.except, f, `${at}.except`) } : {}),
      ...(r.condition !== undefined ? { condition: mapCondition(r.condition, f, `${at}.condition`) } : {}),
    };
  }),

  async read(tx, ws, ctx) {
    const r = await rows<{
      key: string; kind: "record" | "field"; object_type_id: Id; type_key: string; board_id: Id | null; board: string | null; field_id: Id | null; field: string | null;
      actions: string[]; condition: unknown; effect: string | null; applies_to: string[] | null; except_subjects: string[]; description: string | null; archived: boolean;
    }>(tx, sql`
      SELECT a.key, a.kind, a.object_type_id, ot.key AS type_key, a.board_id, bd.key AS board, a.field_id, f.key AS field,
             a.actions, a.condition, a.effect, a.applies_to, a.except_subjects, a.description, a.archived_at IS NOT NULL AS archived
      FROM access_rule a JOIN object_type ot ON ot.id = a.object_type_id
        LEFT JOIN board bd ON bd.id = a.board_id LEFT JOIN field f ON f.id = a.field_id
      WHERE a.workspace_id = ${ws} AND (${ctx.includeArchived} OR a.archived_at IS NULL) ORDER BY a.key`);
    if (!r.length) return [];
    const bundles = new Map((await rows<{ id: Id; key: string }>(tx, sql`SELECT id, key FROM role_bundle WHERE workspace_id = ${ws}`)).map((b) => [b.id, b.key]));
    const name = (s: string) => ROLE_NAMES[s] ?? `bundle:${bundles.get(s.slice(7)) ?? s.slice(7)}`;
    const hiddenFields = ctx.hiddenFields ?? new Set<Id>();
    const hiddenKeys = new Map<Id, Set<string>>();
    if (hiddenFields.size) {
      for (const f of await rows<{ id: Id; object_type_id: Id; key: string }>(tx, sql`
        SELECT id, object_type_id, key FROM field WHERE workspace_id = ${ws} AND dropped_at IS NULL`)) {
        if (hiddenFields.has(f.id)) hiddenKeys.set(f.object_type_id, (hiddenKeys.get(f.object_type_id) ?? new Set()).add(f.key));
      }
    }
    const out: Rule[] = [];
    for (const a of r) {
      if ((a.board_id && ctx.hiddenBoards.has(a.board_id)) || ctx.hiddenTypes?.has(a.object_type_id)) continue;
      if (a.field_id && hiddenFields.has(a.field_id)) continue;
      if (a.kind === "record" && [...fieldKeysIn(a.condition)].some((k) => hiddenKeys.get(a.object_type_id)?.has(k))) continue;
      const audience = {
        ...(a.applies_to ? { appliesTo: a.applies_to.map(name).sort() } : {}),
        ...(a.except_subjects.length ? { except: a.except_subjects.map(name).sort() } : {}),
        ...(a.description ? { description: a.description } : {}),
      };
      out.push(a.kind === "record"
        ? { kind: "record", key: a.key, objectType: a.type_key, ...(a.board ? { board: a.board } : {}), actions: actionsOf(a.actions), condition: ctx.refs(a.condition, `accessRules.${a.key}.condition`), ...audience, ...life(a.archived) }
        : { kind: "field", key: a.key, objectType: a.type_key, field: a.field!, access: a.effect!, ...audience, ...life(a.archived) });
    }
    return out;
  },

  entities: (list) => list.map((x) => ({
    kind: "accessRule", path: `accessRule:${x.key}`, ref: { key: x.key },
    props: {
      kind: x.kind, objectType: x.objectType, board: x.board ?? null, field: x.field ?? null,
      actions: x.kind === "record" ? actionsOf(x.actions) : [], condition: x.kind === "record" ? x.condition ?? null : null,
      access: x.kind === "field" ? x.access ?? null : null,
      appliesTo: x.appliesTo === undefined || x.appliesTo === "everyone" ? "everyone" : sorted(x.appliesTo),
      except: sorted(x.except), description: x.description ?? null, archived: x.archived ?? false,
    },
  })),

  plan(u) {
    const key = u.ref.key;
    const p = u.next.props;
    const audience = { appliesTo: p.appliesTo === "everyone" ? undefined : p.appliesTo, except: (p.except as string[]).length ? p.except : undefined, description: p.description ?? undefined };
    switch (u.change) {
      case "create":
        return [
          {
            op: p.kind === "record"
              ? op({ op: "create_record_rule", key, objectType: p.objectType, board: p.board ?? undefined, actions: p.actions, condition: p.condition, ...audience })
              : op({ op: "create_field_rule", key, objectType: p.objectType, field: p.field, access: p.access, ...audience }),
            phase: PHASE.rule,
          },
          ...(p.archived ? [{ op: op({ op: "archive_access_rule", key }), phase: PHASE.archiveRule }] : []),
        ];
      case "set":
        if (!RULE_PROPS.includes(u.prop!)) return `No operation changes an access rule's ${u.prop === "objectType" ? "record type" : u.prop}: archive it and add another.`;
        return [{ op: op({ op: "update_access_rule", key, set: { [u.prop!]: u.value } }), phase: PHASE.rule }];
      case "archive":
        return [{ op: op({ op: "archive_access_rule", key }), phase: PHASE.archiveRule }];
      case "restore": {
        const set = Object.fromEntries(Object.entries(u.with ?? {}).filter(([k]) => RULE_PROPS.includes(k)));
        return [
          { op: op({ op: "restore_access_rule", key }), phase: PHASE.rule },
          ...(Object.keys(set).length ? [{ op: op({ op: "update_access_rule", key, set }), phase: PHASE.rule }] : []),
        ];
      }
    }
  },
};

export const roleBundlesSection: WorkspaceSection<Bundle[]> = {
  key: "roleBundles",
  owner: "lane RR (lib/access/rules)",
  schema: z.array(BundleEntry).max(500) as unknown as z.ZodType<Bundle[]>,
  io: bundlesIO,
};

export const accessRulesSection: WorkspaceSection<Rule[]> = {
  key: "accessRules",
  owner: "lane RR (lib/access/rules)",
  schema: z.array(RuleEntry).max(2000) as unknown as z.ZodType<Rule[]>,
  io: rulesIO,
};
