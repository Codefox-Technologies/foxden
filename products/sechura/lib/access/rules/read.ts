import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { loadTypeDefs } from "@/lib/core/defs";
import type { Id, ObjectTypeDef } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";
import { fieldsReadBy } from "./decide";
import { liveRules } from "./load";
import { subjectRefs } from "./apply";
import { covers as coversFacts, type AccessRule } from "./model";
import { bundleCannot } from "./bundle-text";

/**
 * Admins see every live rule and role bundle, with members by email. Others see the bundles they are in,
 * and the rules on types they can read that don't name a field hidden from them. Rules on a board the
 * reader can't read are never listed.
 */
export interface RuleView {
  key: string; kind: "record" | "field"; objectType: string; board: string | null;
  field?: string; access?: string; actions?: string[]; condition?: unknown;
  appliesTo: "everyone" | string[]; except: string[];
  appliesToYou: boolean;
}
/** `capabilities` null narrows nothing; `cannot` is what the member role allows and the bundle takes away. */
export interface BundleView { key: string; name: string; capabilities: string[] | null; cannot: string[]; members?: string[]; youAreIn: boolean }
export interface AccessRulesView {
  roleBundles: BundleView[];
  rules: RuleView[];
  /** Per object type key: the reader's own hidden fields aren't listed (they're hidden); read-only ones are. */
  you: { readOnly: Record<string, string[]>; restrictedBoards: string[] };
}

export async function listAccessRules(tx: Tx, actor: Actor): Promise<AccessRulesView> {
  const scope = await loadAccessScope(tx, actor);
  const isAdmin = actor.principal.kind === "member" && actor.principal.role === "admin";
  const ws = actor.principal.workspaceId;
  const mine = new Set((await rows<{ bundle_id: Id }>(tx, sql`SELECT bundle_id FROM role_bundle_member WHERE principal_id = ${actor.principal.id}`)).map((r) => r.bundle_id));
  const bundles = await rows<{ id: Id; key: string; name: string; capabilities: string[] | null; members: string[] }>(tx, sql`
    SELECT b.id, b.key, b.name, b.capabilities,
      COALESCE((SELECT array_agg(COALESCE(p.email, p.key, p.id::text) ORDER BY 1) FROM role_bundle_member m JOIN principal p ON p.id = m.principal_id WHERE m.bundle_id = b.id), '{}') AS members
    FROM role_bundle b WHERE b.workspace_id = ${ws} AND b.archived_at IS NULL ORDER BY b.key`);
  const roleBundles: BundleView[] = bundles.filter((b) => isAdmin || mine.has(b.id)).map((b) => ({
    key: b.key, name: b.name, capabilities: b.capabilities, cannot: bundleCannot(b.capabilities),
    ...(isAdmin ? { members: b.members } : {}), youAreIn: mine.has(b.id),
  }));

  const boardKey = (id: Id | null) => (id ? scope.boards.get(id)?.key ?? null : null);
  const readsType = (t: Id) => [...scope.grants.keys()].some((b) => scope.boards.get(b)?.objectTypeId === t);
  const defsCache = new Map<Id, ObjectTypeDef>();
  const defsOf = async (t: Id) => defsCache.get(t) ?? defsCache.set(t, await loadTypeDefs(tx, t)).get(t)!;
  const facts = scope.rules.facts ?? { kind: actor.principal.kind, role: actor.principal.role, bundleIds: mine };
  const covers = (r: AccessRule) => coversFacts(r.audience, facts);
  const rules: RuleView[] = [];
  for (const r of await liveRules(tx, ws)) {
    if (r.kind === "record" && r.boardId && !scope.grants.has(r.boardId)) continue;
    if (!isAdmin && !readsType(r.objectTypeId)) continue;
    const defs = await defsOf(r.objectTypeId);
    if (!isAdmin) {
      if (r.kind === "field" && scope.rules.hidden.has(r.fieldId)) continue;
      if (r.kind === "record" && fieldsReadBy(r.condition, defs, () => undefined).some((f) => scope.rules.hidden.has(f.id))) continue;
    }
    const base = {
      key: r.key, kind: r.kind, objectType: defs.key, board: r.kind === "record" ? boardKey(r.boardId) : null,
      appliesTo: r.audience.appliesTo ? await subjectRefs(tx, r.audience.appliesTo) : "everyone" as const,
      except: await subjectRefs(tx, r.audience.except), appliesToYou: covers(r),
    };
    rules.push(r.kind === "field"
      ? { ...base, field: defs.fields.find((f) => f.id === r.fieldId)?.key ?? "", access: r.effect }
      : { ...base, actions: r.actions, condition: r.condition });
  }

  const readOnly: Record<string, string[]> = {};
  for (const f of scope.rules.readOnly) {
    const row = (await rows<{ type_key: string; key: string }>(tx, sql`
      SELECT t.key AS type_key, f.key FROM field f JOIN object_type t ON t.id = f.object_type_id WHERE f.id = ${f}`))[0];
    if (row) (readOnly[row.type_key] ??= []).push(row.key);
  }
  const restrictedBoards = [...new Set(scope.rules.record.filter((r) => r.actions.includes("read")).flatMap((r) =>
    r.boardId ? [r.boardId] : [...scope.boards.values()].filter((b) => b.objectTypeId === r.objectTypeId).map((b) => b.id)))]
    .filter((b) => scope.grants.has(b)).map((b) => scope.boards.get(b)!.key).sort();
  return { roleBundles, rules, you: { readOnly, restrictedBoards } };
}
