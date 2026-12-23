import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { capabilitiesOf, requireCapability } from "@/lib/access/capabilities";
import { visibleDefs } from "@/lib/access/decision";
import { visibleTypeIds } from "@/lib/api/lookups";
import { describeConfiguration } from "@/lib/changesets/proposals";
import { loadTypeDefs } from "@/lib/core/defs";
import { typeLabels } from "@/lib/changesets/model";
import type { Id, ObjectTypeDef } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";
import { peopleDirectory, type Person } from "@/lib/ui/directory";

/**
 * Only what the person editing may see. It lists choices; every rule about what a policy may say stays in
 * resolvePolicy, which the save runs.
 */
export interface PolicyEditorData {
  types: Array<{ key: string; name: string; defs: ObjectTypeDef }>;
  people: Person[];
  teams: Array<{ key: string; name: string }>;
}

export async function policyEditorData(tx: Tx, actor: Actor): Promise<PolicyEditorData> {
  requireCapability(actor, "config.propose");
  const scope = await loadAccessScope(tx, actor);
  // A type kept on private boards the person can't read is left out, admins included; anyone but an approver
  // of configuration gets only the types of boards they read.
  const { model } = await describeConfiguration(actor);
  const typeName = typeLabels(model);
  const listed = new Set(model.types.filter((t) => !t.archived).map((t) => t.key));
  const seen = capabilitiesOf(actor).has("config.approve") ? null : visibleTypeIds(scope);
  const ts = await rows<{ id: Id; key: string; name: string }>(tx, sql`
    SELECT id, key, name FROM object_type WHERE workspace_id = ${actor.principal.workspaceId} AND archived_at IS NULL ORDER BY lower(name), id`);
  const types: PolicyEditorData["types"] = [];
  for (const t of ts) {
    if (!listed.has(t.key) || (seen && !seen.has(t.id))) continue;
    types.push({ key: t.key, name: typeName(t.key), defs: visibleDefs(scope, await loadTypeDefs(tx, t.id)) });
  }
  const teams = await rows<{ key: string; name: string }>(tx, sql`
    SELECT key, name FROM team WHERE workspace_id = ${actor.principal.workspaceId} AND archived_at IS NULL ORDER BY lower(name), key`);
  return { types, people: await peopleDirectory(tx, actor), teams };
}
