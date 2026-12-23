import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import type { AccessScope } from "@/lib/access/boards";
import { loadTypeDefs } from "@/lib/core/defs";
import { boardsByType } from "@/lib/core/records/link-targets";
import { listableBoardIds, listRecords } from "@/lib/core/query/list";
import type { Condition } from "@/lib/core/query/ast";
import type { Id } from "@/lib/core/types";
import { one, rows, type Tx } from "@/lib/db/tx";
import type { CellNames, CellResolver } from "./cells";

/**
 * Records are resolved ONLY through `listRecords` with the importer's own actor, so one they can't read
 * resolves exactly like one that doesn't exist, in the same words, in the dry run and the run.
 */
interface Directory {
  principals: Array<{ id: Id; email: string | null; name: string; active: boolean }>;
  teams: Array<{ id: Id; key: string; name: string }>;
}

async function loadDirectory(tx: Tx, workspaceId: Id): Promise<Directory> {
  const principals = await rows<{ id: Id; email: string | null; name: string; deactivated_at: unknown }>(tx, sql`
    SELECT id, email, name, deactivated_at FROM principal
    WHERE workspace_id = ${workspaceId} AND kind IN ('member','guest','agent') ORDER BY created_at, id`);
  const teams = await rows<{ id: Id; key: string; name: string }>(tx, sql`
    SELECT id, key, name FROM team WHERE workspace_id = ${workspaceId} AND archived_at IS NULL ORDER BY key`);
  return {
    principals: principals.map((p) => ({ id: p.id, email: p.email, name: p.name, active: p.deactivated_at === null })),
    teams,
  };
}

export async function cellNames(tx: Tx, workspaceId: Id): Promise<CellNames> {
  const d = await loadDirectory(tx, workspaceId);
  const p = new Map(d.principals.map((x) => [x.id, x.email ?? x.name]));
  const t = new Map(d.teams.map((x) => [x.id, x.name]));
  return { principal: (id) => p.get(id), team: (id) => t.get(id) };
}

export const noVisibleRecord = (ref: string) => `No record you can see matches "${ref}".`;

/** `found`: names already matched to a record, for a caller resolving many batches. Linking to one checks again that the person can see it. */
export async function cellResolver(tx: Tx, actor: Actor, scope: AccessScope, found = new Map<string, { id: Id }>()): Promise<CellResolver> {
  const d = await loadDirectory(tx, actor.principal.workspaceId);
  const zone = (await one<{ timezone: string }>(tx, sql`SELECT timezone FROM workspace WHERE id = ${actor.principal.workspaceId}`))!.timezone;
  const records = new Map<string, { error: string }>();
  const lower = (s: string) => s.trim().toLowerCase();

  return {
    zone,
    principal(ref) {
      const r = lower(ref);
      const hits = d.principals.filter((p) => p.email === r || lower(p.name) === r);
      const byEmail = hits.filter((p) => p.email === r);
      const pick = byEmail.length === 1 ? byEmail : hits;
      if (pick.length > 1) return { error: `More than one person is called "${ref}". Use their email instead.` };
      if (!pick.length) return { error: `No one in this workspace matches "${ref}".` };
      if (!pick[0]!.active) return { error: `${pick[0]!.name} has been deactivated.` };
      return { id: pick[0]!.id };
    },
    team(ref) {
      const r = lower(ref);
      const hit = d.teams.find((t) => t.key === r) ?? d.teams.find((t) => lower(t.name) === r);
      return hit ? { id: hit.id } : { error: `No team matches "${ref}".` };
    },
    async record(typeId, ref) {
      const cacheKey = `${Array.isArray(typeId) ? "boards:" + typeId.join(",") : typeId}\u0000${ref}`;
      const cached = found.get(cacheKey) ?? records.get(cacheKey);
      if (cached) return cached;
      const result = (Array.isArray(typeId)
        ? await findSelected(tx, actor, scope, typeId, ref)
        : await findRecord(tx, actor, scope, typeId, ref)) ?? { error: noVisibleRecord(ref) };
      if ("id" in result) found.set(cacheKey, result);
      else records.set(cacheKey, result);
      return result;
    },
  };
}

async function findSelected(tx: Tx, actor: Actor, scope: AccessScope, ids: Id[], ref: string): Promise<{ id: Id } | { error: string }> {
  let match: { id: Id } | undefined;
  for (const [type, boards] of boardsByType(scope, ids)) {
    const result = await findRecord(tx, actor, scope, type, ref, boards);
    if (!result) continue;
    if ("error" in result) return result;
    if (match) return { error: `More than one record is called "${ref}". Use its ID instead.` };
    match = result;
  }
  return match ?? { error: noVisibleRecord(ref) };
}

async function findRecord(tx: Tx, actor: Actor, scope: AccessScope, typeId: Id, ref: string, allowed?: Id[]): Promise<{ id: Id } | { error: string } | null> {
  const boardIds = (await listableBoardIds(tx, scope, typeId)).filter((id) => !allowed || allowed.includes(id));
  if (!boardIds.length) return null;
  const defs = await loadTypeDefs(tx, typeId);
  const m = ref.trim().match(/^([A-Za-z][A-Za-z0-9]*)-(\d+)$/);
  const filter: Condition = m && m[1]!.toUpperCase() === defs.numberPrefix.toUpperCase()
    ? { op: "eq", left: { attr: "number" }, right: Number(m[2]) }
    : { op: "eq", left: { attr: "title" }, right: ref.trim() };
  const found = await listRecords(tx, actor, { boardIds, filter, limit: 2 });
  if (found.rows.length > 1) return { error: `More than one record is called "${ref}". Use its ID instead.` };
  if (!found.rows.length) return null;
  return { id: found.rows[0]!.id };
}
