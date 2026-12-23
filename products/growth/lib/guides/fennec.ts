import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { GROWTH_TIMELINE_MAX_EVENTS, type GrowthDownloadedEvent } from "@codefox/shared/contracts/growth-fennec.ts";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { tellFennec, type FennecTrouble } from "@/lib/fennec/client";

/**
 * In batches of their own, so a Fennec that does not know downloads yet refuses only these. Only a
 * request's first download, for a contact mirrored from Fennec, made since the link was first on. Each
 * is marked once Fennec took its batch or passed over it; a refused batch goes again.
 */

const BATCH = GROWTH_TIMELINE_MAX_EVENTS;

interface DownloadRow {
  id: string;
  guide_id: string;
  guide_name: string;
  fennec_contact_id: string | null;
  first_download_at: string | Date;
}

/** Oldest first. */
export async function downloadRows(dbx: DbOrTx, since: string, limit = BATCH): Promise<DownloadRow[]> {
  return (await dbx.execute(sql`
    SELECT r.id, r.guide_id, g.title AS guide_name, c.fennec_contact_id, r.first_download_at
    FROM guide_requests r
    JOIN guides g ON g.id = r.guide_id
    JOIN contacts c ON c.id = r.contact_id
    WHERE r.fennec_told_at IS NULL AND r.first_download_at IS NOT NULL AND r.first_download_at >= ${since}::timestamptz
    ORDER BY r.first_download_at, r.id
    LIMIT ${limit}`)) as unknown as DownloadRow[];
}

export function downloadEvent(r: DownloadRow & { fennec_contact_id: string }): GrowthDownloadedEvent {
  return {
    kind: "downloaded",
    contactId: r.fennec_contact_id,
    requestId: r.id,
    guideId: r.guide_id,
    guideName: r.guide_name.trim().slice(0, 300) || "A guide",
    guideUrl: `${env().BASE_URL.replace(/\/+$/, "")}/guides/${encodeURIComponent(r.guide_id)}`,
    at: new Date(r.first_download_at).toISOString(),
  };
}

export async function reportDownloads(db: Db, since: string, now: () => Date, budget: number): Promise<{ events: number; requests: number; more: boolean; trouble: FennecTrouble | null }> {
  let requests = 0;
  let events = 0;
  for (;;) {
    if (requests >= budget) return { events, requests, more: true, trouble: null };
    const rows = await downloadRows(db, since);
    if (rows.length === 0) return { events, requests, more: false, trouble: null };
    const batch = rows.filter((r): r is DownloadRow & { fennec_contact_id: string } => Boolean(r.fennec_contact_id)).map(downloadEvent);
    if (batch.length) {
      requests++;
      const batchId = `gtd_${createHash("sha256").update(batch.map((e) => e.requestId).join("\n")).digest("hex").slice(0, 40)}`;
      const asked = await tellFennec({ batchId, events: batch });
      // An older Fennec refuses the kind: the downloads wait, unmarked; the campaign's events before them
      // went.
      if (!asked.ok) return { events, requests, more: false, trouble: asked.why };
      events += batch.length;
    }
    // Taken, or a contact Fennec does not have (passed over): marked, so the next pass reads on.
    await db.execute(sql`UPDATE guide_requests SET fennec_told_at = ${now().toISOString()} WHERE id IN ${rows.map((r) => r.id)}`);
  }
}
