import { sql } from "drizzle-orm";
import type { Issue } from "@/lib/changesets/ops";
import { loadGraph } from "@/lib/core/computed/graph";
import { loadTypeDefs } from "@/lib/core/defs";
import { compileCondition, validateCondition } from "@/lib/core/query/compile";
import type { Id } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { audienceWithin, type Audience, type FieldRule, type RecordRule } from "./model";
import { fieldsHiddenFromMembers, liveRules, NO_RULES } from "./load";
import { subjectRefs } from "./apply";

/**
 * The configuration checks for access rules:
 * restrictive: a computed field must be hidden from everyone any input is hidden from, for EVERY possible
 * principal, so adding someone to a bundle later can't open a gap. Checking each field's direct inputs
 * covers the chain by induction.
 * compiles: a live record rule's condition still validates. One that doesn't denies everyone it covers.
 * A change set is refused only for the problems it CREATES.
 */
export interface Problem { key: string; message: string; fix?: unknown[] }

async function hiddenAudiences(tx: Tx, rules: FieldRule[]): Promise<Map<Id, Audience[]>> {
  const out = new Map<Id, Audience[]>();
  const add = (f: Id, a: Audience) => out.set(f, [...(out.get(f) ?? []), a]);
  for (const r of rules) if (r.effect === "hidden") add(r.fieldId, r.audience);
  const ids = [...out.keys()];
  if (ids.length) {
    const arr = sql`ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::uuid[]`;
    for (const p of await rows<{ id: Id; partner: Id }>(tx, sql`
      SELECT f.id, (f.options->>'inverseOf')::uuid AS partner FROM field f
      WHERE f.dropped_at IS NULL AND (f.options->>'inverseOf')::uuid = ANY(${arr})
      UNION ALL SELECT (f.options->>'inverseOf')::uuid, f.id FROM field f
      WHERE f.id = ANY(${arr}) AND (f.options->>'inverseOf') IS NOT NULL`)) {
      for (const a of out.get(p.partner) ?? []) add(p.id, a);
    }
  }
  return out;
}

export async function accessProblems(tx: Tx, workspaceId: Id): Promise<Problem[]> {
  const rules = await liveRules(tx, workspaceId);
  const out: Problem[] = [];
  const fieldRules = rules.filter((r): r is FieldRule => r.kind === "field");
  if (fieldRules.length) {
    const hidden = await hiddenAudiences(tx, fieldRules);
    const graph = await loadGraph(tx, workspaceId, { fresh: true });
    const names = new Map((await rows<{ id: Id; key: string; name: string; type_key: string }>(tx, sql`
      SELECT f.id, f.key, f.name, t.key AS type_key FROM field f JOIN object_type t ON t.id = f.object_type_id
      WHERE f.workspace_id = ${workspaceId} AND f.dropped_at IS NULL`)).map((f) => [f.id, f]));
    for (const node of graph.nodes.values()) {
      const inputs = new Set<Id>();
      for (const i of node.inputs) {
        if (isUuid(i.input)) inputs.add(i.input);
        if (i.how.k === "linkFrom" || i.how.k === "linkTo") inputs.add(i.how.edgeField);
      }
      if (node.edge) inputs.add(node.edge.field);
      const mine = hidden.get(node.fieldId) ?? [];
      for (const input of inputs) {
        const theirs = hidden.get(input);
        if (!theirs?.length || audienceWithin(theirs, mine)) continue;
        const c = names.get(node.fieldId);
        const i = names.get(input);
        if (!c || !i) continue;
        const fix = [];
        for (const r of fieldRules.filter((x) => x.fieldId === input && x.effect === "hidden")) {
          fix.push({
            op: "create_field_rule", key: `${c.key}_as_${r.key}`.slice(0, 63), objectType: c.type_key, field: c.key, access: "hidden",
            appliesTo: r.audience.appliesTo ? await subjectRefs(tx, r.audience.appliesTo) : "everyone",
            ...(r.audience.except.length ? { except: await subjectRefs(tx, r.audience.except) } : {}),
          });
        }
        out.push({
          key: `restrictive:${node.fieldId}:${input}`,
          message: `The calculated field ${c.name} (${c.type_key}) reads ${i.name}, which a field rule hides from some people, but ${c.name} would still show to them. Give ${c.name} the same rule in this change set.`,
          fix,
        });
      }
    }
  }
  // The other direction from set_board_portal's own check: a rule may not hide
  // from members a field the portal already shows clients.
  if (fieldRules.length) {
    const hiddenFromMembers = await fieldsHiddenFromMembers(tx, workspaceId, rules);
    if (hiddenFromMembers.size) {
      for (const x of await rows<{ board_id: Id; board: string; field_id: Id; field: string }>(tx, sql`
        SELECT bp.board_id, b.name AS board, f.id AS field_id, f.name AS field
        FROM board_portal bp JOIN board b ON b.id = bp.board_id CROSS JOIN LATERAL unnest(bp.exposed_field_ids) AS e(id) JOIN field f ON f.id = e.id
        WHERE bp.workspace_id = ${workspaceId} AND bp.enabled AND b.archived_at IS NULL`)) {
        const key = hiddenFromMembers.get(x.field_id);
        if (!key) continue;
        out.push({
          key: `portal:${x.board_id}:${x.field_id}`,
          message: `The field rule ${key} would hide ${x.field} from members, but the ${x.board} portal shows it to clients, and clients never see more than the staff who serve them. Stop showing it in that board's portal first.`,
        });
      }
    }
  }
  for (const r of rules.filter((x): x is RecordRule => x.kind === "record")) {
    try {
      const defs = await loadTypeDefs(tx, r.objectTypeId);
      const lookup = (id: Id) => (id === defs.id ? defs : undefined);
      const stored = validateCondition(r.condition, defs, "access", lookup);
      // Stored rules hold ids, never keys, so no scope is consulted: an empty one compiles them.
      compileCondition({ defs, lookup, context: "access", scope: { actor: undefined as never, boards: new Map(), grants: new Map(), approvalRecords: new Map(), rules: NO_RULES },
        env: { me: r.id, myTeams: [], today: "2000-01-01", now: new Date(0), timezone: "UTC" } }, stored, "acc_check");
    } catch (e) {
      out.push({
        key: `compiles:${r.id}`,
        message: `The record rule ${r.key} no longer works (${e instanceof Error ? e.message : "its condition doesn't compile"}), so it now hides every record it covers. Update or archive it in this change set.`,
      });
    }
  }
  return out;
}

/** Problems after the change set that weren't there before it. */
export function newProblems(before: Problem[], after: Problem[]): Issue[] {
  const had = new Set(before.map((p) => p.key));
  return after.filter((p) => !had.has(p.key)).map((p) => ({ path: ["operations"], code: "access_rule_problem", message: p.message, ...(p.fix?.length ? { fix: p.fix } : {}) }));
}
