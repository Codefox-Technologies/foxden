import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import type { OutwardSource, WaitingItem } from "../types";

/** Released by the mailbox's owner or a manager, against the reply print. */
export const outreachReplySource: OutwardSource = {
  kind: "outreach_reply",
  async waiting(dbx: DbOrTx, viewer) {
    const rows = (await dbx.execute(sql`
      SELECT m.id, m.subject, m.from_address, m.draft, mb.address AS mailbox, mb.owner_id, u.name AS asker, u.kind AS asker_kind
      FROM outreach_messages m
      JOIN outreach_mailboxes mb ON mb.id = m.mailbox_id
      LEFT JOIN users u ON u.id = (m.draft ->> 'asked_by')
      WHERE m.direction = 'in' AND (m.draft ->> 'state') = 'waiting'
      ORDER BY (m.draft ->> 'asked_at'), m.id`)) as unknown as Array<{ id: string; subject: string | null; from_address: string | null; draft: { asked_by: string | null; asked_at: string | null; note: string | null }; mailbox: string; owner_id: string; asker: string | null; asker_kind: string | null }>;
    const manager = viewer.kind !== "agent" && viewer.role === "admin";
    return rows.map(
      (r): WaitingItem => ({
        kind: "outreach_reply",
        id: r.id,
        title: r.subject ? `Re: ${r.subject.replace(/^re:\s*/i, "")}` : "A reply to outreach",
        detail: r.from_address ? `To ${r.from_address}` : null,
        href: `/inbox?queue=outreach&open=${encodeURIComponent(r.id)}`,
        asks: "Send this reply",
        askedBy: r.draft.asked_by ? { id: r.draft.asked_by, name: r.asker ?? "An agent", agent: r.asker_kind === "agent" } : null,
        askedAt: r.draft.asked_at ? new Date(r.draft.asked_at) : new Date(),
        askedFor: null,
        note: r.draft.note,
        where: `From ${r.mailbox}, in the person's thread`,
        decide: viewer.kind !== "agent" && (manager || viewer.id === r.owner_id),
      }),
    );
  },
};
