/**
 * The mail a partner referral sends (Phase 3, S-6).
 *
 * Referrals arrive at 21:00 on a Sunday. The one thing this has to do is let
 * somebody act on it from the phone in their hand, which is why the craft here
 * is entirely in the links: **the mobile number is a `tel:` link and the address
 * is a `mailto:`, so the mail IS the call sheet.** Bastian reads it on a phone
 * and rings back from the same screen, without a laptop and without the CRM.
 *
 * Transactional, and deliberately NOT through `queueTemplateEmail` and the
 * `email_messages` outbox — the same reasoning as the portal's invite mail one
 * file over. That outbox attaches a `List-Unsubscribe` pair to everything it
 * sends, and a referral alert must not be suppressible by somebody having once
 * unsubscribed from a newsletter.
 *
 * Nothing here ever reaches the referred person. Not now, not automatically,
 * ever: that first contact is a human call, and it is the promise the receipt
 * made on the partner's screen.
 */

import { eq } from "drizzle-orm";
import { firstResponseDueAt } from "@/common/business-days";
import { businessTimeZone, env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { companies, contacts, leads, partners } from "@/db/schema";
import { DEFAULT_LEAD_NOUN, renameLead, type LeadNoun } from "@/modules/leads/noun";
import { getSettings } from "@/modules/settings/registry";
import { staffMail, subjectLine, type EmailBlock } from "@/modules/messaging/layout";

export interface ReferralAlert {
  partnerName: string;
  firstName: string;
  lastName: string | null;
  jobTitle: string | null;
  company: string | null;
  email: string | null;
  phone: string | null;
  message: string | null;
  /** When the first-response task falls due — the promise, with a clock on it. */
  dueAt: Date;
  /** Absolute link to the lead, for whoever is at a desk after all. */
  leadUrl: string;
}

/**
 * The referral on a lead, as both notices tell it: the pop-up, which goes out
 * with the lead in the capture's own transaction, and the mail, which the
 * `lead.referral_alert` job sends. Null when there is nothing to tell — no such
 * lead, or one that credits no partner because its token was refused.
 */
export async function referralAlertFor(
  db: DbOrTx,
  leadId: string,
): Promise<{ brandId: string; alert: ReferralAlert } | null> {
  const [row] = await db
    .select({
      brandId: leads.brandId,
      createdAt: leads.createdAt,
      message: leads.message,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      jobTitle: contacts.jobTitle,
      email: contacts.email,
      phone: contacts.phone,
      company: companies.name,
      partnerName: partners.name,
    })
    .from(leads)
    .innerJoin(contacts, eq(contacts.id, leads.contactId))
    .leftJoin(companies, eq(companies.id, leads.companyId))
    .leftJoin(partners, eq(partners.id, leads.partnerId))
    .where(eq(leads.id, leadId))
    .limit(1);
  if (!row || !row.partnerName) return null;
  return {
    brandId: row.brandId,
    alert: {
      partnerName: row.partnerName,
      firstName: row.firstName,
      lastName: row.lastName,
      jobTitle: row.jobTitle,
      company: row.company,
      email: row.email,
      phone: row.phone,
      message: row.message,
      // The team's reply window (PROC-03), as the reply task and the portal read it.
      dueAt: firstResponseDueAt(row.createdAt, undefined, (await getSettings(db)).firstResponseBusinessDays),
      leadUrl: `${env().APP_ORIGIN.replace(/\/+$/, "")}/leads/${leadId}`,
    },
  };
}

/** "Due back by Tue 17:00" — a weekday and a time on the business clock,
 *  because that is what turns an alert into a commitment with a clock on it. */
function dueTime(d: Date): string {
  return d.toLocaleString("en-GB", {
    timeZone: businessTimeZone(),
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** `+27 82 555 1234` → `+27825551234`, which is what a phone will dial. */
function telHref(phone: string): string {
  return phone.replace(/[^\d+]/g, "");
}

export function referralAlertSubject(alert: ReferralAlert): string {
  const who = [alert.firstName, alert.lastName].filter(Boolean).join(" ");
  const role = alert.jobTitle ? `, ${alert.jobTitle}` : "";
  const at = alert.company ? ` at ${alert.company}` : "";
  // The subject alone has to be enough to decide whether to open it standing up.
  //
  // A subject is a mail HEADER, not markup — a `<img>` in it is inert, and
  // escaping would only show a partner their own name with entities in it. What
  // is NOT inert is a newline: a CR or LF here ends the Subject header and
  // whatever follows becomes a header of its own, which is how a name field on
  // a public form turns into a Bcc. Collapsed to a space, along with every other
  // control character.
  return subjectLine(`Referral from ${alert.partnerName}: ${who}${role}${at}`);
}

export function referralAlertBody(
  alert: ReferralAlert,
  formatDate: (d: Date) => string = dueTime,
  /** This instance's word for a lead, for the link back to it. */
  leadNoun: LeadNoun = DEFAULT_LEAD_NOUN,
): { text: string; html: string } {
  const who = [alert.firstName, alert.lastName].filter(Boolean).join(" ");
  const due = formatDate(alert.dueAt);

  // A row with an address is a link: the number dials and the address composes, from the same screen.
  const rows: Array<[label: string, value: string, href?: string]> = [];
  if (alert.jobTitle) rows.push(["Job title", alert.jobTitle]);
  if (alert.company) rows.push(["Company", alert.company]);
  if (alert.phone) rows.push(["Mobile", alert.phone, `tel:${telHref(alert.phone)}`]);
  if (alert.email) rows.push(["Email", alert.email, `mailto:${alert.email}`]);

  const body: EmailBlock[] = [
    ...(rows.length ? [{ rows }] : []),
    ...(alert.message ? [{ quote: alert.message }] : []),
    `Call them by ${due}.`,
  ];
  return staffMail({
    title: `${alert.partnerName} referred ${who}`,
    preheader: `Call them by ${due}.`,
    body,
    action: { url: alert.leadUrl, label: renameLead("Open the lead", leadNoun) },
  });
}

/** The pop-up, which is the same commitment on the device the call is made from. */
export function referralPushPayload(
  alert: ReferralAlert,
  formatDate: (d: Date) => string = dueTime,
): { title: string; body: string } {
  const who = [alert.firstName, alert.lastName].filter(Boolean).join(" ");
  return {
    // Its own notification, never the generic "New inbound lead" — a referral
    // that reads like one gets read like one.
    title: `${alert.partnerName} referred ${who}`,
    body: `${alert.company ? `${alert.company}. ` : ""}Due back by ${formatDate(alert.dueAt)}.`,
  };
}
