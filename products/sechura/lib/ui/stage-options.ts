import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { loadTypeDefs } from "@/lib/core/defs";
import { rolesOf } from "@/lib/core/roles";
import type { Id } from "@/lib/core/types";
import type { Tx } from "@/lib/db/tx";
import { stagesOf } from "./filter-facets";

/**
 * The type's main status; one hidden from the reader is not offered. Whether this person may set it on a
 * given record is still the write path's to decide.
 */
export interface StageOption { key: string; label: string; colour: string }
export type StageOptions = Record<Id, { field: string; stages: StageOption[] }>;

export async function stageOptions(tx: Tx, actor: Actor, typeIds: readonly Id[]): Promise<StageOptions> {
  if (!typeIds.length) return {};
  const scope = await loadAccessScope(tx, actor);
  const out: StageOptions = {};
  for (const id of new Set(typeIds)) {
    const defs = await loadTypeDefs(tx, id);
    const status = rolesOf(defs, scope.rules.hidden).status;
    if (!status) continue;
    out[id] = { field: status.key, stages: stagesOf(defs, status).map((s) => ({ key: s.key, label: s.label, colour: s.colour })) };
  }
  return out;
}
