import { randomBytes } from "node:crypto";
import { createCapabilityTokens } from "@codefox/shared/crypto/capability-token.ts";
import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, readableBoardByKey } from "@/lib/access/boards";
import { requireCapability } from "@/lib/access/capabilities";
import { env } from "@/lib/config/env";
import { loadTypeDefs } from "@/lib/core/defs";
import { DomainError, isDomainError, notFound } from "@/lib/core/errors";
import type { Operand } from "@/lib/core/query/ast";
import type { Id } from "@/lib/core/types";
import { one, toDate, withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { isUuid, newId } from "@/lib/ids";
import { actingActor, actingAs, type ActingAs } from "@/lib/jobs/acting";
import { DONE_RETENTION_MS } from "@/lib/jobs/purge";
import { enqueueJob } from "@/lib/jobs/service";
import { objectStore } from "@/lib/storage";
import { columnsFor, exportView, type ViewDefinition } from "./export";
import type { SheetFormat } from "./sheet";

/**
 * The worker builds the file AS the requester with their access WHEN IT RUNS, so a record they lost access
 * to after asking is never in it. It is downloaded through a short-lived signed link that re-checks, when
 * used, that the requester is still active and can still read the board.
 */
export interface ExportJobView {
  id: Id;
  boardId: Id;
  format: SheetFormat;
  status: "pending" | "running" | "done" | "failed";
  fileName: string | null;
  rowCount: number | null;
  failure: string | null;
  /** When done; valid for LINK_TTL_MS from this read. */
  downloadUrl: string | null;
  createdAt: Date;
  expiresAt: Date | null;
}

/** The file itself lives DONE_RETENTION_MS. */
export const LINK_TTL_MS = 15 * 60_000;

const tokens = createCapabilityTokens({ secret: () => env().APP_SECRET, namespace: "sechura-export" });

interface Row {
  id: Id; workspace_id: Id; board_id: Id; requested_by: Id; channel: ActingAs["channel"]; credential_id: Id | null;
  scope: ActingAs["scope"]; view: ViewDefinition; format: SheetFormat; name: string | null;
  status: ExportJobView["status"]; file_name: string | null; content_type: string | null; storage_key: string | null;
  row_count: number | null; failure: string | null; created_at: unknown; expires_at: unknown;
}

const actingOf = (r: Row): ActingAs => ({ principalId: r.requested_by, channel: r.channel, credentialId: r.credential_id, scope: r.scope });

/** Relative to the app's origin. */
export function downloadPath(id: Id, now = Date.now()): string {
  const exp = now + LINK_TTL_MS;
  return `/api/io/exports/${id}/download?exp=${exp}&sig=${tokens.mint([id], { expiresMs: exp })}`;
}

function viewOf(r: Row): ExportJobView {
  const expiresAt = toDate(r.expires_at);
  const live = r.status === "done" && expiresAt !== null && expiresAt.getTime() > Date.now();
  return {
    id: r.id, boardId: r.board_id, format: r.format, status: r.status, fileName: r.file_name,
    rowCount: r.row_count, failure: r.failure, downloadUrl: live ? downloadPath(r.id) : null,
    createdAt: toDate(r.created_at)!, expiresAt,
  };
}

export async function requestExport(
  actor: Actor, input: { board: string; view: ViewDefinition; format: SheetFormat; name?: string },
): Promise<ExportJobView> {
  if (input.format !== "csv" && input.format !== "xlsx") throw new DomainError("validation", "Export as csv or xlsx.");
  requireCapability(actor, "export");
  return withCommandTx(async (tx) => {
    const scope = await loadAccessScope(tx, actor);
    const board = readableBoardByKey(scope, input.board) ?? (scope.grants.has(input.board) ? scope.boards.get(input.board) : undefined);
    if (!board) throw notFound("board");
    const defs = await loadTypeDefs(tx, board.objectTypeId);
    const group: Operand | null = input.view.groupBy ?? (input.view.kanban ? { field: input.view.kanban.statusField } : null);
    columnsFor(defs, input.view, group); // An unknown column is refused now, not in the worker
    const id = newId();
    const a = actingAs(actor);
    await tx.execute(sql`
      INSERT INTO export_job (id, workspace_id, board_id, requested_by, channel, credential_id, scope, view, format, name)
      VALUES (${id}, ${actor.principal.workspaceId}, ${board.id}, ${a.principalId}, ${a.channel}, ${a.credentialId}, ${a.scope},
              ${JSON.stringify(input.view)}::jsonb, ${input.format}, ${input.name?.slice(0, 200) ?? null})`);
    await enqueueJob(tx, "export.run", { exportId: id }, { idempotencyKey: `export.run:${id}` });
    return viewOf((await one<Row>(tx, sql`SELECT * FROM export_job WHERE id = ${id}`))!);
  });
}

/** Only for the person who asked for it (anyone else: not_found). */
export async function getExport(actor: Actor, id: Id): Promise<ExportJobView> {
  if (!isUuid(id)) throw notFound("export");
  const r = await withReadSnapshot((tx) => one<Row>(tx, sql`
    SELECT * FROM export_job WHERE id = ${id}::uuid AND workspace_id = ${actor.principal.workspaceId} AND requested_by = ${actor.principal.id}`));
  if (!r) throw notFound("export");
  return viewOf(r);
}

/**
 * Idempotent: a finished export is left alone. A refusal fails the export with its message; anything else
 * throws, so the outbox retries it.
 */
export async function runExport(exportId: Id): Promise<void> {
  const r = await withCommandTx(async (tx) => {
    const row = await one<Row>(tx, sql`SELECT * FROM export_job WHERE id = ${exportId} FOR UPDATE`);
    if (!row || row.status === "done" || row.status === "failed") return null;
    await tx.execute(sql`UPDATE export_job SET status = 'running' WHERE id = ${exportId}`);
    return row;
  });
  if (!r) return;

  let file: Awaited<ReturnType<typeof exportView>>;
  try {
    const actor = await withReadSnapshot((tx) => actingActor(tx, actingOf(r)));
    file = await exportView(actor, { board: r.board_id, view: r.view, format: r.format, name: r.name ?? undefined });
  } catch (e) {
    if (!isDomainError(e)) throw e;
    const message = e.code === "not_found" ? "You can no longer see that board." : e.message;
    await withCommandTx((tx) => tx.execute(sql`
      UPDATE export_job SET status = 'failed', failure = ${message}, finished_at = now() WHERE id = ${exportId} AND status = 'running'`));
    return;
  }
  // Write-once store: a retried run never reuses a key a crashed one may have written.
  const key = `exports/${exportId}/${randomBytes(8).toString("hex")}.${r.format}`;
  await objectStore().put(key, file.body);
  const done = await withCommandTx((tx) => one<{ id: Id }>(tx, sql`
    UPDATE export_job SET status = 'done', file_name = ${file.fileName}, content_type = ${file.contentType}, storage_key = ${key},
      size_bytes = ${file.body.length}, row_count = ${file.rowCount}, finished_at = now(),
      expires_at = now() + make_interval(secs => ${DONE_RETENTION_MS / 1000})
    WHERE id = ${exportId} AND status = 'running' RETURNING id`));
  if (!done) await objectStore().delete(key); // Another run finished it first
}

/**
 * not_found when the signature or expiry doesn't check out, the export isn't done or has expired, or the
 * requester can no longer read the board.
 */
export async function readExportDownload(
  id: string, exp: string | null, sig: string | null,
): Promise<{ fileName: string; contentType: string; body: Buffer }> {
  if (!isUuid(id) || !tokens.verifyExpiring([id], exp, sig)) throw notFound("export");
  const r = await withReadSnapshot(async (tx) => {
    const row = await one<Row>(tx, sql`SELECT * FROM export_job WHERE id = ${id}::uuid`);
    if (!row || row.status !== "done" || !row.storage_key) return null;
    const expiresAt = toDate(row.expires_at);
    if (!expiresAt || expiresAt.getTime() <= Date.now()) return null;
    const actor = await actingActor(tx, actingOf(row));
    const scope = await loadAccessScope(tx, actor);
    if (!scope.grants.has(row.board_id) || !scope.boards.has(row.board_id)) return null;
    try { requireCapability(actor, "export"); } catch { return null; }
    return row;
  });
  if (!r) throw notFound("export");
  return { fileName: r.file_name!, contentType: r.content_type!, body: await objectStore().get(r.storage_key!) };
}
