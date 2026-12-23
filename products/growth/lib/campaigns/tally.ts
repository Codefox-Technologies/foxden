import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import type { EmailDocument } from "@/lib/design/document";

export interface CampaignTally {
  drafts: number;
  scheduled: number;
  sending: number;
  paused: number;
  sentRecently: number;
}

export async function campaignTally(dbx: DbOrTx): Promise<CampaignTally> {
  const [row] = (await dbx.execute(sql`
    SELECT count(*) FILTER (WHERE state = 'draft')::int AS drafts,
           count(*) FILTER (WHERE state = 'scheduled')::int AS scheduled,
           count(*) FILTER (WHERE state = 'sending')::int AS sending,
           count(*) FILTER (WHERE state = 'paused')::int AS paused,
           count(*) FILTER (WHERE state = 'sent' AND finished_at > now() - interval '30 days')::int AS sent_recently
      FROM campaigns WHERE journey_id IS NULL`)) as unknown as Array<{ drafts: number; scheduled: number; sending: number; paused: number; sent_recently: number }>;
  return { drafts: row?.drafts ?? 0, scheduled: row?.scheduled ?? 0, sending: row?.sending ?? 0, paused: row?.paused ?? 0, sentRecently: row?.sent_recently ?? 0 };
}

/** The scheduled campaign that goes first, with its email, or null when none waits for its time. */
export async function nextScheduled(dbx: DbOrTx): Promise<{ id: string; name: string; subject: string; scheduledAt: Date; document: EmailDocument } | null> {
  const [row] = (await dbx.execute(sql`
    SELECT id, name, subject, scheduled_at, document FROM campaigns
     WHERE journey_id IS NULL AND state = 'scheduled' AND scheduled_at IS NOT NULL
     ORDER BY scheduled_at ASC LIMIT 1`)) as unknown as Array<{ id: string; name: string; subject: string; scheduled_at: Date | string; document: EmailDocument }>;
  return row ? { id: row.id, name: row.name, subject: row.subject, scheduledAt: new Date(row.scheduled_at), document: row.document } : null;
}
