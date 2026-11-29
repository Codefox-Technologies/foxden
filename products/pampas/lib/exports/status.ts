import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { exports as exportsTable } from "@/lib/db/schema";
import { exportDownloadUrl } from "./sign";

export interface ExportStatus {
  id: string;
  status: "pending" | "done" | "failed";
  url: string | null;
  expiresAt: string | null;
}

/** Shared by the bearer-authed status route and the admin-session export
 * actions — both just need "is it ready, and if so what's the URL". */
export async function getExportStatus(exportId: string): Promise<ExportStatus | null> {
  const [row] = await db.select().from(exportsTable).where(eq(exportsTable.id, exportId)).limit(1);
  if (!row) return null;
  const expiresMs = row.status === "ready" && row.retentionAt !== null ? row.retentionAt.getTime() : null;
  return {
    id: row.id,
    status: row.status === "ready" ? "done" : row.status === "failed" ? "failed" : "pending",
    url: expiresMs === null ? null : exportDownloadUrl(row.id, expiresMs),
    expiresAt: expiresMs === null ? null : new Date(expiresMs).toISOString(),
  };
}
