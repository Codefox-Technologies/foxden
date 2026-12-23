import { eq, sql } from "drizzle-orm";
import type { ProviderReport } from "@codefox/shared/email/provider-reports.ts";
import type { DbOrTx } from "@/lib/db/client";
import { addressHealth, bounceReports, type BounceAction, type BounceMatched, type BounceReportKind, type BounceReportSource } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

/** Null for one it does not keep (a delivery, an open, an acceptance). */
export function logKindOf(report: ProviderReport): BounceReportKind | null {
  switch (report.type) {
    case "bounced":
      return report.bounce === "hard" ? "hard" : report.bounce === "blocked" ? "other" : "soft";
    case "complained":
      return "complaint";
    case "unsubscribed":
      return "unsubscribed";
    default:
      return null;
  }
}

export const SOURCE_WORDS: Readonly<Record<BounceReportSource, string>> = {
  resend: "Resend",
  ses: "Amazon SES",
  postmark: "Postmark",
  sendgrid: "SendGrid",
  mailbox: "Bounce mailbox",
};

/** Null when it was kept before (the same delivery again): nothing more is done. */
export async function logReport(
  tx: DbOrTx,
  input: {
    source: BounceReportSource;
    deliveryKey: string;
    kind: BounceReportKind;
    address: string | null;
    code: string | null;
    detail: string | null;
    matched: BounceMatched;
    campaignId: string | null;
    contactId: string | null;
    action: BounceAction;
    reportedAt: Date;
    serviceId: string | null;
    mailboxId: string | null;
  },
): Promise<string | null> {
  const rows = await tx
    .insert(bounceReports)
    .values({ id: newId("brp"), ...input, deliveryKey: input.deliveryKey.slice(0, 300), code: input.code?.slice(0, 80) ?? null, detail: input.detail?.slice(0, 300) ?? null })
    .onConflictDoNothing({ target: bounceReports.deliveryKey })
    .returning({ id: bounceReports.id });
  return rows[0]?.id ?? null;
}

export async function countSoft(tx: DbOrTx, address: string, at: Date): Promise<number> {
  const [row] = await tx
    .insert(addressHealth)
    .values({ normalizedEmail: address, softInRow: 1, lastSoftAt: at })
    .onConflictDoUpdate({ target: addressHealth.normalizedEmail, set: { softInRow: sql`${addressHealth.softInRow} + 1`, lastSoftAt: at } })
    .returning({ n: addressHealth.softInRow });
  return row?.n ?? 1;
}

export async function deliveredTo(tx: DbOrTx, address: string, at: Date): Promise<void> {
  await tx.update(addressHealth).set({ softInRow: 0, lastDeliveredAt: at }).where(sql`${addressHealth.normalizedEmail} = ${address} AND ${addressHealth.softInRow} > 0`);
}

export async function eraseDeliveryTraces(tx: DbOrTx, address: string): Promise<void> {
  await tx.delete(bounceReports).where(eq(bounceReports.address, address));
  await tx.delete(addressHealth).where(eq(addressHealth.normalizedEmail, address));
}

/**
 * An unsigned report's claim on a message: the LATEST message Growth sent `address` at or before the report, and only
 * when no unsigned report has claimed it yet. So each new real send allows at most one unsigned count, and no forger
 * can spend the address's older sends.
 */
export async function claimMessageFor(tx: DbOrTx, address: string, at: Date): Promise<Date | null> {
  await tx.insert(addressHealth).values({ normalizedEmail: address }).onConflictDoNothing();
  const [row] = (await tx.execute(sql`SELECT unsigned_through FROM address_health WHERE normalized_email = ${address} FOR UPDATE`)) as unknown as Array<{ unsigned_through: string | Date | null }>;
  const [latest] = (await tx.execute(sql`
    SELECT max(sent) AS sent FROM (
      SELECT r.sent_at AS sent FROM contacts c JOIN campaign_recipients r ON r.contact_id = c.id
        WHERE c.normalized_email = ${address} AND r.sent_at IS NOT NULL
      UNION ALL SELECT t.sent_at FROM test_sends t WHERE lower(t.to_email) = ${address}
      UNION ALL SELECT s.last_mailed_at FROM form_signups s JOIN contacts c ON c.id = s.contact_id
        WHERE c.normalized_email = ${address} AND s.last_mailed_at IS NOT NULL
    ) m WHERE sent <= ${at.toISOString()}::timestamptz`)) as unknown as Array<{ sent: string | Date | null }>;
  if (!latest?.sent) return null;
  const sent = new Date(latest.sent);
  if (row?.unsigned_through && sent.getTime() <= new Date(row.unsigned_through).getTime()) return null;
  await tx.update(addressHealth).set({ unsignedThrough: sent }).where(eq(addressHealth.normalizedEmail, address));
  return sent;
}
