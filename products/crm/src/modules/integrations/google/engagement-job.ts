import { and, eq, isNull, lt, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { engagementMailboxes, env, features } from "@/config/env";
import { companyEngagement, contacts, users } from "@/db/schema";
import { aggregateEngagement, domainOf } from "./engagement";
import { getSettings } from "@/modules/settings/registry";
import { outlookMailboxWindows } from "@/modules/integrations/microsoft/service";
import { mailboxWindow } from "./google-api";
import { MOCK_SELF_EMAIL, mockSearchMessages } from "./mock";
import { providerName } from "./service";
import type { GmailMessage } from "./types";

/**
 * Nightly team-wide engagement rollup (worker job `engagement.recompute`).
 *
 * mock  — builds the message window from the CRM's own contacts, so the
 *         dashboard works end-to-end without Workspace setup. MICROSOFT_PROVIDER=mock
 *         builds the same window, so an Outlook demo fills Reports too; with both
 *         mocks on it is built once, not twice.
 * google — reads each team mailbox via the service account (domain-wide
 *          delegation); skipped with a log line when GOOGLE_SA_KEY_BASE64
 *          is unset.
 * microsoft: reads each connected person's own Outlook mailbox, and with
 *          MICROSOFT_APPLICATION_MAIL the mailboxes ENGAGEMENT_MAILBOXES names,
 *          beside whatever Google read; a message in both is counted once.
 *
 * Only aggregates are stored (company_engagement) — never message
 * subjects or bodies.
 *
 * Nothing under sign-in only (GOOGLE_SIGNIN_ONLY): the service account is a
 * credential of its own, so it would go on reading every team mailbox while
 * Settings says nobody's mail is read.
 */
export async function runEngagementRecompute(tx: DbOrTx): Promise<number> {
  const provider = providerName();
  const google = provider !== "off" && !features.googleSignInOnly();
  const outlook = env().MICROSOFT_PROVIDER === "microsoft";
  const mock = (google && provider === "mock") || env().MICROSOFT_PROVIDER === "mock";
  if (!google && !outlook && !mock) return 0;

  // People only: the agent's address has no mailbox to read, and its domain
  // says nothing about which side of a conversation is ours.
  const teamRows = await tx
    .select({ email: users.email })
    .from(users)
    .where(and(isNull(users.disabledAt), eq(users.kind, "person")));
  const teamEmails = teamRows.map((r) => r.email.toLowerCase());
  const orgDomains = new Set(
    teamEmails.map((e) => domainOf(e)).filter((d): d is string => Boolean(d)),
  );

  const listed = engagementMailboxes();
  const mailboxes = listed ?? teamEmails;

  const contactRows = await tx
    .select({ email: contacts.email, companyId: contacts.companyId })
    .from(contacts);
  const domainToCompany = new Map<string, string>();
  for (const row of contactRows) {
    const domain = domainOf(row.email);
    if (domain && row.companyId && !domainToCompany.has(domain)) {
      domainToCompany.set(domain, row.companyId);
    }
  }
  if (domainToCompany.size === 0) return 0;

  const messagesByMailbox = new Map<string, GmailMessage[]>();
  let mailboxFailed = false;
  if (mock) {
    const people = contactRows
      .filter((r) => r.email)
      .map((r) => ({ email: r.email! }));
    const mailbox = mailboxes[0] ?? MOCK_SELF_EMAIL;
    messagesByMailbox.set(mailbox, mockSearchMessages({ people, limit: 1000 }).items);
  }
  if (google && provider === "google" && env().GOOGLE_SA_KEY_BASE64) {
    for (const mailbox of mailboxes) {
      try {
        messagesByMailbox.set(mailbox, await mailboxWindow(mailbox));
      } catch (err) {
        console.error(`[engagement] mailbox ${mailbox} failed:`, err);
        mailboxFailed = true;
      }
    }
  }
  if (outlook) {
    const { windows, failed } = await outlookMailboxWindows(tx, listed ? new Set(listed) : null);
    for (const [mailbox, messages] of windows) {
      messagesByMailbox.set(mailbox, [...(messagesByMailbox.get(mailbox) ?? []), ...messages]);
    }
    mailboxFailed ||= failed;
  }
  // Nothing was read: no service account, and nobody connected. That says nothing
  // about the companies, so what the last run wrote stays.
  if (messagesByMailbox.size === 0) {
    console.log("[engagement] no mailbox to read: rollup skipped");
    return 0;
  }

  const aggregates = aggregateEngagement(messagesByMailbox, orgDomains, new Date(), (await getSettings(tx)).engagementScore);
  let written = 0;
  const computedAt = new Date();
  for (const agg of aggregates) {
    const companyId = domainToCompany.get(agg.domain);
    if (!companyId) continue;
    await tx
      .insert(companyEngagement)
      .values({
        companyId,
        messages90d: agg.messages90d,
        inbound90d: agg.inbound90d,
        outbound90d: agg.outbound90d,
        lastInboundAt: agg.lastInboundAt ? new Date(agg.lastInboundAt) : null,
        lastOutboundAt: agg.lastOutboundAt ? new Date(agg.lastOutboundAt) : null,
        score: agg.score,
        computedAt,
      })
      .onConflictDoUpdate({
        target: companyEngagement.companyId,
        set: {
          messages90d: agg.messages90d,
          inbound90d: agg.inbound90d,
          outbound90d: agg.outbound90d,
          lastInboundAt: agg.lastInboundAt ? new Date(agg.lastInboundAt) : null,
          lastOutboundAt: agg.lastOutboundAt ? new Date(agg.lastOutboundAt) : null,
          score: agg.score,
          computedAt,
        },
      });
    written += 1;
  }
  // A company this run did not refresh has no mail in the window now: drop its
  // row rather than keep a frozen score. Only after every mailbox was read, so
  // one that failed cannot wipe the companies only it would have refreshed;
  // in the caller's transaction, with the upserts.
  if (!mailboxFailed) {
    await tx.delete(companyEngagement).where(lt(companyEngagement.computedAt, computedAt));
  }
  void sql;
  return written;
}
