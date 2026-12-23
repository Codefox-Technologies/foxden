import { sql } from "drizzle-orm";
import { byContacts, byMailbox, notLeft, personOf } from "@/lib/compliance/people/kit";

/** By any variant of their mailbox. A person's erase takes it, contact or not. */
export const deliveryPerson = personOf(
  "What came back about their address: bounces and the receiving server's words",
  [
    {
      kind: "bounce_report",
      from: (s) => sql`FROM bounce_reports b WHERE (${byMailbox(sql`b.address`, s)} OR ${byContacts(sql`b.contact_id`, s)})`,
      at: sql`b.received_at`,
      select: sql`b.address, b.kind AS bounce, b.code, b.detail, b.source, b.action`,
      order: sql`b.id`,
    },
    {
      kind: "address_health",
      from: (s) => sql`FROM address_health h WHERE ${byMailbox(sql`h.normalized_email`, s)}`,
      at: sql`coalesce(h.last_soft_at, h.last_delivered_at)`,
      select: sql`h.normalized_email AS address, h.soft_in_row, h.last_delivered_at`,
      order: sql`h.normalized_email`,
    },
  ],
  {
    // A contact Fennec manages that the erase leaves keeps its own reports and its address's health.
    async erase(tx, s, left) {
      const reports = (await tx.execute(
        sql`DELETE FROM bounce_reports b WHERE (${byMailbox(sql`b.address`, s)} OR ${byContacts(sql`b.contact_id`, s)}) AND ${notLeft(left, { contact: sql`b.contact_id`, address: sql`b.address` })} RETURNING b.id`,
      )) as unknown as unknown[];
      const health = (await tx.execute(sql`DELETE FROM address_health h WHERE ${byMailbox(sql`h.normalized_email`, s)} AND ${notLeft(left, { address: sql`h.normalized_email` })} RETURNING h.normalized_email`)) as unknown as unknown[];
      return reports.length + health.length;
    },
  },
);
