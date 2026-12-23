import { sql } from "drizzle-orm";
import { loadActor, type Actor } from "@/lib/access/actor";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { canReadRecord, recordAccessView } from "@/lib/access/decision";
import { one, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { loadTypeDefs, typeOfRecord } from "../defs";
import { notFound } from "../errors";
import { loadRecords, type LoadedRecord } from "../records/rows";
import type { Id, ObjectTypeDef, RecordRow } from "../types";

export interface ReadableCard { scope: AccessScope; defs: ObjectTypeDef; rec: LoadedRecord }

/** Unknown, malformed and unreadable ids all answer `not_found` (no existence leak). */
export async function readableCard(tx: Tx, actor: Actor, recordId: Id): Promise<ReadableCard> {
  if (!isUuid(recordId)) throw notFound();
  const typeId = await typeOfRecord(tx, actor.principal.workspaceId, recordId);
  if (!typeId) throw notFound();
  const defs = await loadTypeDefs(tx, typeId);
  const [rec] = await loadRecords(tx, defs, [recordId]);
  const scope = await loadAccessScope(tx, actor);
  if (!rec || !canReadRecord(scope, recordAccessView(defs, rec.row))) throw notFound();
  return { scope, defs, rec };
}

/** For READ decisions only. Deactivated principals, clients and automations have none. */
export async function readerActor(tx: Tx, workspaceId: Id, principalId: unknown): Promise<Actor | null> {
  if (!isUuid(principalId)) return null;
  const p = await one<{ kind: string; deactivated_at: unknown }>(tx, sql`
    SELECT kind, deactivated_at FROM principal WHERE id = ${principalId} AND workspace_id = ${workspaceId}`);
  if (!p || p.deactivated_at || !["member", "guest", "agent"].includes(p.kind)) return null;
  return loadActor(tx, principalId, { channel: p.kind === "agent" ? "agent" : "ui" });
}

/** The only gate on being told about a record. */
export async function principalCanRead(tx: Tx, defs: ObjectTypeDef, row: RecordRow, principalId: Id): Promise<boolean> {
  const who = await readerActor(tx, row.workspaceId, principalId);
  if (!who) return false;
  return canReadRecord(await loadAccessScope(tx, who), recordAccessView(defs, row));
}

/** A person who can read it now. Never an agent: nothing shows an agent an inbox. */
export async function notifiable(tx: Tx, defs: ObjectTypeDef, row: RecordRow, principalId: Id): Promise<boolean> {
  const who = await readerActor(tx, row.workspaceId, principalId);
  if (!who || who.principal.kind === "agent") return false;
  return canReadRecord(await loadAccessScope(tx, who), recordAccessView(defs, row));
}
