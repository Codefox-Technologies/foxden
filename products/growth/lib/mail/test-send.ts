import { composeEmail } from "@codefox/shared/email/compose.ts";
import { productEmailBrand } from "@codefox/shared/email/shell.ts";
import { eq, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import { companyName } from "@/lib/company/name";
import type { Db } from "@/lib/db/client";
import { contacts, testSends, type DomainStatus } from "@/lib/db/schema";
import { MAIL_OFF, mailConfigured, sendMail } from "@/lib/email/transport";
import { newId } from "@/lib/ids";
import { designContext, personValues } from "@/lib/design/context";
import { checkDocument } from "@/lib/design/document";
import { readShowAs, SHOW_AS_WORDS } from "@/lib/design/conditions-server";
import { mustFix } from "@/lib/design/findings";
import { renderEmail } from "@/lib/design/render";
import { getTemplate, refusalFor } from "@/lib/design/templates";
import { limitReached, takeFromDailyAllowance } from "./allowance";
import { defaultSender, fromLine, mayCarry, senderOf, type SenderRow } from "./senders";
import { growthTags, type GrowthEmailType } from "./tags";
import { DOMAIN_STATUS_COPY, MAIL_REFUSE, TEST_SENDS_PER_HOUR, domainLimitReached } from "./words";

/**
 * "Send me a test": one plain message to the person who asked, and to nobody else, whatever a caller names. It is
 * counted against the daily limit. With no mail service it is refused and nothing is counted.
 */

export function testMail(input: { sender: Pick<SenderRow, "name" | "email" | "replyTo" | "domain" | "domainStatus">; company: string }) {
  const { sender, company } = input;
  const subject = `A test from ${sender.name}`;
  const status = DOMAIN_STATUS_COPY[sender.domainStatus as DomainStatus].label.toLowerCase();
  const { html, text } = composeEmail({
    brand: productEmailBrand("growth", { name: company, descriptor: HEAD.name, look: "paper" }),
    preheader: `Mail from ${sender.email} reached you.`,
    title: "This is a test",
    body: [
      `You asked ${HEAD.name} for a test from the sender ${sender.name}. This is it, and it came only to you.`,
      {
        rows: [
          ["From", fromLine(sender)],
          ["Replies go to", sender.replyTo ?? sender.email],
          ["Sending domain", `${sender.domain} (${status})`],
        ],
      },
      "If it reached your inbox, mail from this sender gets through. If it went to spam, or the domain does not pass, add the records Settings, Sending shows for it and check again.",
    ],
    byline: HEAD.name,
  });
  return { subject, html, text };
}

export interface TestSent {
  id: string;
  /** Always the address of the person who asked. */
  to: string;
  /** `sent`: the mail service took it; `captured`: a test mailbox on this server did. */
  outcome: "sent" | "captured";
  /** The provider's id for it, which its reports name; null when nothing gave one. */
  providerMessageId: string | null;
  sender: { id: string; name: string; email: string };
}

/**
 * Send `by` a test from the sender `senderId`: anyone who can use Growth, to themselves. With `serviceId`, it goes
 * through that mail service even when it is not in use.
 */
export async function sendTestEmail(db: Db, by: User, senderId: string, now: Date = new Date(), opts: { serviceId?: string } = {}): Promise<Refused | TestSent> {
  const through = await serviceRefusal(db, opts.serviceId);
  if (through) return { error: through };
  const sender = await senderOf(db, senderId);
  if (!sender) return { error: NO_SENDER };
  const no = mayCarry(sender, "self");
  if (no) return { error: no };
  return deliver(db, by, sender, testMail({ sender, company: await companyName(db) }), { type: "sender_test", now, serviceId: opts.serviceId ?? null });
}

/** Null when it can. */
async function serviceRefusal(db: Db, serviceId: string | undefined): Promise<string | null> {
  if (!serviceId) return (await mailConfigured()) ? null : MAIL_OFF;
  const { getServiceRow, canCarry } = await import("@/lib/delivery/router");
  const row = await getServiceRow(db, serviceId);
  if (!row || row.archivedAt) return "No mail service has that id: list_mail_services names them.";
  if (row.state === "unreadable") return `${row.name}'s key no longer opens on this server. Enter its key again on its page.`;
  return canCarry(row) ? null : row.kind === "suite" ? MAIL_OFF : `${row.name} cannot send from this server.`;
}

const NO_SENDER = "No sender has that id: list_senders, or Settings, Sending, names them.";
export const NO_DEFAULT_SENDER = "Add a sender on Settings, Sending first: a test goes from one.";

/**
 * "Send me a test" of a design as it stands, saved or not, to the person asking and nobody else. Refused while the
 * design has anything a save refuses.
 */
export async function sendDesignTest(
  db: Db,
  by: User,
  input: {
    document?: unknown;
    templateId?: string;
    senderId?: string;
    subject?: string;
    campaignId?: string;
    /** Condition ids to treat as holding, or "every"; absent, no condition. */
    show?: unknown;
    /** Their values, and the conditions that hold for them now. */
    asContactId?: string;
    /** A translation's test, where the footer says Growth's own. */
    footerWords?: { why: string; unsubscribe: string };
  },
  now: Date = new Date(),
): Promise<Refused | TestSent> {
  if (!(await mailConfigured())) return { error: MAIL_OFF };
  const template = input.templateId ? await getTemplate(db, input.templateId) : null;
  if (input.templateId && !template) return { error: "No template has that id: list_templates, or the Templates page, names them." };
  const source = input.document ?? template?.document;
  if (source === undefined) return { error: "Give the design to send: a template, or a document." };
  const sender = input.senderId ? await senderOf(db, input.senderId) : await defaultSender(db);
  if (!sender) return { error: input.senderId ? NO_SENDER : NO_DEFAULT_SENDER };
  const no = mayCarry(sender, "self");
  if (no) return { error: no };
  const ctx = await designContext(db);
  const { document, problems } = checkDocument(source, { attributeKeys: new Set(ctx.attributeKeys) });
  if (!document) return { error: refusalFor(problems) };
  const blocking = problems.filter((p) => p.level === "fix");
  if (blocking.length) return { error: refusalFor(blocking) };
  const subject = `Test: ${input.subject?.trim() || template?.name || "your email"}`.slice(0, 200);
  let values = personValues(by, ctx.company.name);
  let contactName: string | undefined;
  if (input.asContactId) {
    const [c] = await db.select().from(contacts).where(eq(contacts.id, input.asContactId)).limit(1);
    if (!c) return { error: SHOW_AS_WORDS.contact };
    values = { first_name: c.firstName, last_name: c.lastName, company: c.company, email: c.email, attributes: c.attributes };
    contactName = [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email;
  }
  const shown = await readShowAs(db, document, { show: input.show, contactId: input.asContactId ?? null, contactName });
  if ("error" in shown) return shown;
  const rendered = renderEmail(document, { ...ctx, values, subject, ...(shown.as ? { show: shown.as } : {}), ...(input.footerWords ? { footerWords: input.footerWords } : {}) });
  const fixes = mustFix(rendered.findings);
  if (fixes.length) return { error: refusalFor(fixes) };
  return deliver(db, by, sender, { subject, html: rendered.html, text: rendered.text }, { type: "template_test", now, templateId: template?.id ?? null, campaignId: input.campaignId ?? null });
}

async function deliver(
  db: Db,
  by: User,
  sender: SenderRow,
  mail: { subject: string; html: string; text: string },
  opts: { type: Extract<GrowthEmailType, "sender_test" | "template_test">; now: Date; templateId?: string | null; campaignId?: string | null; serviceId?: string | null },
): Promise<Refused | TestSent> {
  const { now } = opts;
  // A test is one person's: a few an hour each, so neither a person nor a looping agent can use up the day's limit.
  const [recent] = (await db.execute(sql`
    SELECT count(*)::int AS n FROM test_sends WHERE user_id = ${by.id} AND sent_at > ${new Date(now.getTime() - 3_600_000).toISOString()}::timestamptz`)) as unknown as Array<{ n: number }>;
  if ((recent?.n ?? 0) >= TEST_SENDS_PER_HOUR) return { error: MAIL_REFUSE.testsPerHour };
  // Counted against the workspace's day and the sender's domain's (a new domain's slow start counts tests too).
  const taken = await takeFromDailyAllowance(db, 1, now, "campaigns", sender.domainId);
  if (taken.granted === 0) return { error: taken.limitedBy === "domain" && taken.domain?.cap != null ? domainLimitReached(sender.domain, taken.domain.cap) : limitReached(taken) };

  const id = newId("tst");
  let result;
  try {
    result = await sendMail({
      ...mail,
      to: by.email,
      from: fromLine(sender),
      ...(sender.replyTo ? { replyTo: sender.replyTo } : {}),
      emailType: opts.type,
      tags: growthTags(opts.type, { test_send_id: id }),
      idempotencyKey: `growth:test:${id}`,
      ...(opts.serviceId ? { serviceId: opts.serviceId } : {}),
    });
  } catch (err) {
    console.warn(`[mail] test ${id} from ${sender.id} was not taken:`, err instanceof Error ? err.message : err);
    return { error: "The mail service did not take the test. Check the sending domain on Settings, Sending, then try again." };
  }
  // A mail service that is set up never answers `suppressed`, except the test mailbox, which captured it.
  const outcome = result.outcome === "suppressed" ? "captured" : "sent";
  const providerMessageId = result.messageId ?? null;
  await db.transaction(async (tx) => {
    await tx.insert(testSends).values({ id, senderId: sender.id, userId: by.id, toEmail: by.email, outcome, providerMessageId, sentAt: now, templateId: opts.templateId ?? null, serviceId: opts.serviceId ?? null });
    await writeAudit(
      tx,
      opts.type === "sender_test"
        ? { actor: { type: "user", id: by.id }, action: "mail.test_sent", targetType: "sender", targetId: sender.id, meta: { outcome } }
        : opts.campaignId
          ? { actor: { type: "user", id: by.id }, action: "campaign.test_sent", targetType: "campaign", targetId: opts.campaignId, meta: { outcome } }
          : { actor: { type: "user", id: by.id }, action: "template.test_sent", targetType: opts.templateId ? "template" : "sender", targetId: opts.templateId ?? sender.id, meta: { outcome } },
    );
  });
  return { id, to: by.email, outcome, providerMessageId, sender: { id: sender.id, name: sender.name, email: sender.email } };
}
