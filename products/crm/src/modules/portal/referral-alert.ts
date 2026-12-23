/**
 * The number is a `tel:` link and the address a `mailto:`, so the mail can be acted on from a phone. Not
 * through `queueTemplateEmail`: the alert must not be suppressible by an unsubscribe. Nothing here may
 * ever reach the referred person: the first contact is a human call, as the partner was promised.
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
  dueAt: Date;
  leadUrl: string;
}

/** Null when there is no such lead, or it credits no partner because its token was refused. */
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
      // The team's reply window, as the reply task and the portal read it.
      dueAt: firstResponseDueAt(row.createdAt, undefined, (await getSettings(db)).firstResponseBusinessDays),
      leadUrl: `${env().APP_ORIGIN.replace(/\/+$/, "")}/leads/${leadId}`,
    },
  };
}

/** "Due back by Tue 17:00", on the business clock. */
function dueTime(d: Date): string {
  return d.toLocaleString("en-GB", {
    timeZone: businessTimeZone(),
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** `+27 82 555 1234` becomes `+27825551234`. */
function telHref(phone: string): string {
  return phone.replace(/[^\d+]/g, "");
}

export function referralAlertSubject(alert: ReferralAlert): string {
  const who = [alert.firstName, alert.lastName].filter(Boolean).join(" ");
  const role = alert.jobTitle ? `, ${alert.jobTitle}` : "";
  const at = alert.company ? ` at ${alert.company}` : "";
  // A subject is a mail header: a CR or LF in a name would start a header of its own, such as a Bcc, so
  // control characters collapse to a space. No HTML escaping, which would only show entities.
  return subjectLine(`Referral from ${alert.partnerName}: ${who}${role}${at}`);
}

export function referralAlertBody(
  alert: ReferralAlert,
  formatDate: (d: Date) => string = dueTime,
  leadNoun: LeadNoun = DEFAULT_LEAD_NOUN,
): { text: string; html: string } {
  const who = [alert.firstName, alert.lastName].filter(Boolean).join(" ");
  const due = formatDate(alert.dueAt);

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

export function referralPushPayload(
  alert: ReferralAlert,
  formatDate: (d: Date) => string = dueTime,
): { title: string; body: string } {
  const who = [alert.firstName, alert.lastName].filter(Boolean).join(" ");
  return {
    // Never the generic "New inbound lead".
    title: `${alert.partnerName} referred ${who}`,
    body: `${alert.company ? `${alert.company}. ` : ""}Due back by ${formatDate(alert.dueAt)}.`,
  };
}
