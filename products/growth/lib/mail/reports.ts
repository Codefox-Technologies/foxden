import { and, eq, isNull, lte, or, sql } from "drizzle-orm";
import type { ProviderReport } from "@codefox/shared/email/provider-reports.ts";
import { isEmail, normalizeEmail } from "@/lib/audience/email";
import { suppressAddresses } from "@/lib/audience/suppressions";
import { writeAudit } from "@/lib/audit/write";
import { evaluateSelfPause } from "@/lib/campaigns/pausing";
import { nudgeFennec } from "@/lib/fennec/report";
import { applyRecipientReport, isRecipientReport } from "@/lib/campaigns/reports";
import type { Db, DbOrTx } from "@/lib/db/client";
import { bounceReports, campaignRecipients, formSignups, instanceSettings, mailServices, SUITE_SERVICE_ID, testSends, type BounceAction, type BounceMatched, type ReportState } from "@/lib/db/schema";
import { readRef, tagsOfRef } from "@/lib/delivery/ref";
import { claimMessageFor, countSoft, deliveredTo, logKindOf, logReport, SOURCE_WORDS } from "@/lib/delivery/reports/log";
import { isGrowthMail } from "./tags";

/**
 * What Growth does with a report a provider, or the bounce mailbox, sent about a message (its signature, credentials
 * or signed reference already checked):
 * - One whose tags name another app is that app's on a shared account: left alone. One with no tags is Growth's only
 * when its message is found.
 * - What came back is kept in `bounce_reports`; the same delivery twice does nothing more.
 * - A hard bounce, a complaint and an unsubscribe put the address on the do-not-mail list. A soft bounce is counted,
 * and N in a row with no delivery between do too (0 never). A refusal of the sender (`blocked`) is never held against
 * the address. A delivery ends the soft run.
 * - `matched: "address_only"` (no signed reference) counts soft at most, and only against the address's latest send,
 * once, so forged reports can never put an address on the list by themselves. `matched: "none"`, and a report whose
 * tags name something this install never had, are kept and nothing is done.
 * - A campaign's self-pause is read after the report is recorded, in a transaction of its own.
 */
export interface ReportFrom {
  serviceId?: string | null;
  mailboxId?: string | null;
  matched?: Extract<BounceMatched, "address_only" | "none"> | null;
}

const TEST_REPORTS = new Set<string>(["delivered", "bounced", "complained", "delivery_delayed", "opened", "clicked"] satisfies ReportState[]);

/** The tags a report stands for: its own, else what Growth's signed reference in its message id says. */
function tagsOf(report: ProviderReport): Record<string, string> {
  if (report.tags.app) return report.tags;
  const ref = readRef(report.messageId);
  return ref ? { ...tagsOfRef(ref), ...report.tags } : report.tags;
}

async function locate(tx: DbOrTx, tags: Record<string, string>, messageId: string | null): Promise<{ matched: Exclude<BounceMatched, "address_only">; campaignId: string | null; contactId: string | null; foreign?: true }> {
  const foreign = { matched: "none" as const, campaignId: null, contactId: null, foreign: true as const };
  if (tags.campaign_id && tags.contact_id) {
    const [row] = await tx.select({ id: campaignRecipients.contactId }).from(campaignRecipients).where(and(eq(campaignRecipients.campaignId, tags.campaign_id), eq(campaignRecipients.contactId, tags.contact_id))).limit(1);
    return row ? { matched: "campaign", campaignId: tags.campaign_id, contactId: tags.contact_id } : foreign;
  }
  if (tags.test_send_id) {
    const [t] = await tx.select({ id: testSends.id }).from(testSends).where(eq(testSends.id, tags.test_send_id)).limit(1);
    return t ? { matched: "test", campaignId: null, contactId: null } : foreign;
  }
  if (tags.form_signup_id) {
    const [s] = await tx.select({ contactId: formSignups.contactId }).from(formSignups).where(eq(formSignups.id, tags.form_signup_id)).limit(1);
    return s ? { matched: "confirmation", campaignId: null, contactId: s.contactId } : foreign;
  }
  if (messageId) {
    const [row] = await tx.select({ campaignId: campaignRecipients.campaignId, contactId: campaignRecipients.contactId }).from(campaignRecipients).where(eq(campaignRecipients.providerMessageId, messageId)).limit(1);
    if (row) return { matched: "campaign", ...row };
    const [test] = await tx.select({ id: testSends.id }).from(testSends).where(eq(testSends.providerMessageId, messageId)).limit(1);
    if (test) return { matched: "test", campaignId: null, contactId: null };
  }
  return { matched: "none", campaignId: null, contactId: null };
}

/** The do-not-mail note for a report: where it came from and what it said. */
function noteOf(report: ProviderReport, extra?: string): string {
  const source = SOURCE_WORDS[report.provider];
  const said = report.type === "bounced" ? [report.code, report.detail].filter(Boolean).join(" ") : report.type === "unsubscribed" || report.type === "rejected" ? (report.detail ?? "") : "";
  return `${source}: ${extra ?? (said || (report.type === "complained" ? "marked as spam" : report.type))}`.slice(0, 300);
}

export async function applyReport(db: Db, given: ProviderReport, from: ReportFrom = {}): Promise<void> {
  // A report from before the delivery area named no provider: it was Resend's, the one there was.
  const report = { ...given, provider: given.provider ?? "resend" } as ProviderReport;
  // The suite's own webhook.
  from = { ...from, serviceId: from.serviceId ?? (report.provider === "resend" ? SUITE_SERVICE_ID : null) };
  const tags = tagsOf(report);
  // Another app's mail on a shared account.
  if (tags.app && !isGrowthMail(tags)) return;
  const campaign = await db.transaction(async (tx) => {
    const found = await locate(tx, tags, report.messageId);
    // A report with no tag of Growth's is Growth's only if its message is found (or the bounce mailbox matched it).
    if (!tags.app && found.matched === "none" && !from.matched) return null;
    const matched: BounceMatched = from.matched === "address_only" ? "address_only" : found.matched;
    const kind = logKindOf(report);
    const addresses = report.to.filter(isEmail).map(normalizeEmail);
    const address = addresses[0] ?? null;
    let action: BounceAction = "none";

    if (kind) {
      // Kept first: the same delivery again, even arriving at the same moment, finds its row (the delivery key is unique)
      // and changes nothing more.
      const logId = await logReport(tx, {
        source: report.provider,
        deliveryKey: report.deliveryId,
        kind,
        address,
        code: report.type === "bounced" ? (report.code ?? null) : null,
        detail: report.type === "bounced" || report.type === "unsubscribed" ? report.detail : null,
        matched,
        campaignId: found.campaignId,
        contactId: found.contactId,
        action: "none",
        reportedAt: report.at,
        serviceId: from.serviceId ?? null,
        mailboxId: from.mailboxId ?? null,
      });
      if (!logId) return null;
      // A report matched by address alone (a bounce mailbox's, unsigned) is a soft bounce at most; one about an address
      // Growth never mailed is only kept.
      const effective = from.matched === "none" || found.foreign ? "other" : matched === "address_only" && kind !== "other" ? "soft" : kind;
      if (address && (effective === "hard" || effective === "complaint" || effective === "unsubscribed")) {
        const reason = effective === "hard" ? "bounced" : effective === "complaint" ? "complained" : "unsubscribed";
        const added = await suppressAddresses(tx, [{ normalizedEmail: address, reason, source: "provider" as const, note: noteOf(report) }]);
        action = "do_not_mail";
        if (added.length > 0 && reason !== "unsubscribed") {
          await writeAudit(tx, { actor: { type: "system" }, action: reason === "bounced" ? "mail.bounced" : "mail.complained", targetType: "suppression", meta: { count: added.length } });
          await nudgeFennec(tx, reason);
        } else if (added.length > 0) {
          await writeAudit(tx, { actor: { type: "system" }, action: "mail.unsubscribed_at_provider", targetType: "suppression", meta: { count: added.length, source: report.provider } });
        }
      } else if (address && effective === "soft" && (matched !== "address_only" || (await claimMessageFor(tx, address, report.at)))) {
        // An unsigned report counts only against the address's latest send, and once for it.
        const n = await countSoft(tx, address, report.at);
        const [settings] = await tx.select({ limit: instanceSettings.softBouncesInRow }).from(instanceSettings).limit(1);
        const limit = settings?.limit ?? 3;
        action = "counted";
        if (limit > 0 && n >= limit) {
          const why = report.type === "bounced" ? (report.detail ?? report.code ?? "") : "";
          const added = await suppressAddresses(tx, [{ normalizedEmail: address, reason: "bounced", source: "provider" as const, note: `${limit} soft bounces in a row, the last from ${SOURCE_WORDS[report.provider]}${why ? `: ${why}` : ""}`.slice(0, 300) }]);
          action = "do_not_mail";
          if (added.length > 0) {
            await writeAudit(tx, { actor: { type: "system" }, action: "mail.soft_bounces_listed", targetType: "suppression", meta: { count: added.length, in_row: limit } });
            await nudgeFennec(tx, "bounced");
          }
        }
      }
      if (action !== "none") await tx.update(bounceReports).set({ action }).where(eq(bounceReports.id, logId));
    }
    // A message another install sent moves nothing here: no row, no soft run.
    if (found.foreign) return null;
    if (report.type === "delivered") for (const a of addresses) await deliveredTo(tx, a, report.at);
    // At most once a minute: every report of a large send would otherwise queue on this one row's lock.
    if (from.serviceId)
      await tx
        .update(mailServices)
        .set({ lastReportAt: report.at })
        .where(and(eq(mailServices.id, from.serviceId), sql`(${mailServices.lastReportAt} IS NULL OR ${mailServices.lastReportAt} < ${report.at.toISOString()}::timestamptz - interval '1 minute')`));

    const testId = tags.test_send_id;
    if (testId) {
      // A test's page shows what a reader would see: a provider's acceptance, rejection or unsubscribe is not one of them.
      if (!TEST_REPORTS.has(report.type)) return null;
      await tx
        .update(testSends)
        .set({ report: report.type as ReportState, reportDetail: report.type === "bounced" ? report.detail : null, reportedAt: report.at })
        .where(and(eq(testSends.id, testId), or(isNull(testSends.reportedAt), lte(testSends.reportedAt, report.at))));
      return null;
    }
    // A bounce mailbox's unsigned report never moves a row: it matched an address, or nothing, not a message.
    if (from.matched) return null;
    return isRecipientReport(report) ? applyRecipientReport(tx, { ...report, tags }) : null;
  });
  if (campaign?.moved && (report.type === "bounced" || report.type === "complained")) await evaluateSelfPause(db, campaign.campaignId);
}
