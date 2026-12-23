import { and, eq, sql } from "drizzle-orm";
import type { ProviderReport } from "@codefox/shared/email/provider-reports.ts";
import type { DbOrTx } from "@/lib/db/client";
import { campaignRecipients, type RecipientState } from "@/lib/db/schema";
import { recipientReported } from "@/lib/outgoing-events/email";

/**
 * Reports arrive late, early (before the worker has written `sent`) and more than once, so a report only ever moves a
 * row forward: sent, a soft bounce, delivered, a hard bounce, a complaint. A report for a row Growth had given up on
 * (skipped, failed, still in doubt) means the message did go, and the row says so.
 */

type Reported = Extract<ProviderReport, { type: "delivered" | "bounced" | "complained" | "sent" | "rejected" }>;

const rank = (state: RecipientState, bounce: "hard" | "soft" | null): number => {
  switch (state) {
    case "sent":
      return 1;
    case "bounced":
      return bounce === "hard" ? 4 : 2;
    case "delivered":
      return 3;
    case "complained":
      return 5;
    default:
      // queued, sending, skipped, failed: nothing the provider said yet.
      return 0;
  }
};

export const isRecipientReport = (r: ProviderReport): r is Reported =>
  r.type === "delivered" || r.type === "bounced" || r.type === "complained" || r.type === "sent" || r.type === "rejected";

export const REJECTED = (detail: string | null) => `The mail service took it and did not send it${detail ? `: ${detail}` : "."}`;

/** Apply one report. Answers the campaign it was about, or null when it names no recipient of Growth's. */
export async function applyRecipientReport(tx: DbOrTx, report: Reported): Promise<{ campaignId: string; moved: boolean } | null> {
  const campaignId = report.tags.campaign_id;
  const contactId = report.tags.contact_id;
  const by =
    campaignId && contactId
      ? and(eq(campaignRecipients.campaignId, campaignId), eq(campaignRecipients.contactId, contactId))
      : report.messageId
        ? eq(campaignRecipients.providerMessageId, report.messageId)
        : null;
  if (!by) return null;
  const [row] = await tx.select().from(campaignRecipients).where(by).for("update").limit(1);
  if (!row) return null;

  const at = report.at;
  // A rejection (Amazon took the message and did not send it, a virus) fails a row no stronger report has moved past
  // being sent; `sent` (the provider's acceptance) settles a row in doubt, or one given up on as in doubt.
  if (report.type === "rejected") {
    if (rank(row.state, row.bounce) > 1) return { campaignId: row.campaignId, moved: false };
    await tx
      .update(campaignRecipients)
      .set({ state: "failed", failure: REJECTED(report.detail), nextAttemptAt: null, providerMessageId: row.providerMessageId ?? report.messageId, updatedAt: new Date() })
      .where(and(eq(campaignRecipients.campaignId, row.campaignId), eq(campaignRecipients.contactId, row.contactId)));
    return { campaignId: row.campaignId, moved: true };
  }
  const bounce = report.type === "bounced" ? (report.bounce === "hard" ? "hard" : "soft") : null;
  const moved = rank(report.type, bounce) > rank(row.state, row.bounce);
  await tx
    .update(campaignRecipients)
    .set({
      ...(moved
        ? {
            state: report.type,
            bounce: report.type === "bounced" ? bounce : row.bounce,
            skipReason: null,
            suppression: null,
            failure: report.type === "bounced" ? (report.detail ?? null) : null,
            nextAttemptAt: null,
            ...(report.type === "sent" && !row.sentAt ? { sentAt: at } : {}),
          }
        : {}),
      providerMessageId: row.providerMessageId ?? report.messageId,
      ...(report.type === "delivered" && !row.deliveredAt ? { deliveredAt: at } : {}),
      ...(report.type === "bounced" && !row.bouncedAt ? { bouncedAt: at } : {}),
      ...(report.type === "complained" && !row.complainedAt ? { complainedAt: at } : {}),
      reportAt: sql`greatest(${campaignRecipients.reportAt}, ${at.toISOString()}::timestamptz)`,
      updatedAt: new Date(),
    })
    .where(and(eq(campaignRecipients.campaignId, row.campaignId), eq(campaignRecipients.contactId, row.contactId)));
  if (moved && (report.type === "bounced" || report.type === "complained")) {
    await recipientReported(tx, { campaignId: row.campaignId, contactId: row.contactId, state: report.type, hard: bounce === "hard", at });
  }
  return { campaignId: row.campaignId, moved };
}
