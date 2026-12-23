import { sql } from "drizzle-orm";
import { isRefused } from "@/lib/access/manage";
import { byContacts, byMailbox, notLeft, personOf } from "@/lib/compliance/people/kit";
import { removeRecipient } from "@/lib/results-reports/reports";
import { pauseIfNobody } from "@/lib/results-reports/send";

/** Every row that still holds the address, a stopped one too until the address is cleared. */
const mailRows = (s: Parameters<typeof byMailbox>[1]) =>
  sql`FROM results_report_recipients r JOIN results_reports m ON m.id = r.report_id WHERE r.kind = 'address' AND r.address IS NOT NULL AND ${byMailbox(sql`r.address`, s)}`;

export const analyticsPerson = personOf(
  "Actions on the website, funnels entered, and Results mails to their address",
  [
    {
      kind: "site_action",
      from: (s) => sql`FROM tracked_events e WHERE ${byContacts(sql`e.contact_id`, s)}`,
      at: sql`e.at`,
      select: sql`e.name, e.kind, e.path`,
      order: sql`e.id::text`,
    },
    {
      kind: "funnel_entry",
      from: (s) => sql`FROM funnel_entries f JOIN funnels n ON n.id = f.funnel_id WHERE ${byContacts(sql`f.contact_id`, s)}`,
      at: sql`f.entered_at`,
      select: sql`n.name AS funnel, f.reached`,
      order: sql`f.id::text`,
    },
    {
      kind: "results_mail",
      from: mailRows,
      at: sql`r.added_at`,
      select: sql`m.name AS mail, (r.removed_at IS NULL) AS sending`,
      order: sql`r.id`,
    },
  ],
  {
    // Actions and funnel entries go with the contact (ON DELETE CASCADE). An address a Results mail goes to is tied to no
    // contact, so it is cleared here unless the erase leaves a contact at that address.
    async erase(tx, s, left) {
      if (!s.mailboxes.length) return 0;
      const gone = (await tx.execute(sql`
        UPDATE results_report_recipients r SET address = NULL, pending = false, removed_at = coalesce(r.removed_at, now()), removed_how = coalesce(r.removed_how, 'unsubscribe')
        WHERE r.kind = 'address' AND r.address IS NOT NULL AND ${byMailbox(sql`r.address`, s)} AND ${notLeft(left, { address: sql`r.address` })}
        RETURNING r.report_id`)) as unknown as Array<{ report_id: string }>;
      const mails = [...new Set(gone.map((g) => g.report_id))];
      return { erased: gone.length, after: async (db) => Promise.all(mails.map((id) => pauseIfNobody(db, id))) };
    },
    stops: [
      {
        key: "results_mails",
        label: "Stop Results mails",
        done: "Results mails no longer go to their address",
        applies: async (dbx, s) =>
          s.mailboxes.length > 0 && ((await dbx.execute(sql`SELECT 1 ${mailRows(s)} AND r.removed_at IS NULL LIMIT 1`)) as unknown as unknown[]).length > 0,
        async run(db, by, s) {
          const rows = (await db.execute(sql`SELECT r.id, r.report_id ${mailRows(s)} AND r.removed_at IS NULL`)) as unknown as Array<{ id: string; report_id: string }>;
          for (const r of rows) {
            const done = await removeRecipient(db, by, r.report_id, r.id);
            if (isRefused(done)) return done;
            await pauseIfNobody(db, r.report_id);
          }
        },
      },
    ],
  },
);
