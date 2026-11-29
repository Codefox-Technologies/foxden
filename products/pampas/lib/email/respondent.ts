import { and, eq, sql as dsql } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import { db } from "@/lib/db/client";
import { instanceSettings, outboundEmailCounters } from "@/lib/db/schema";
import { mailConfigured, sendMail } from "./transport";
import { escapeHtml, headerLine, pampasEmailBrand, PAMPAS_BYLINE } from "./templates";
import { composeEmail, type ComposeInput } from "@codefox/shared/email/compose.ts";
import { unsubscribeHeaders } from "@codefox/shared/email/envelope.ts";

/**
 * Respondent-facing email: the five templates (invite, reminder, OTP,
 * resume, auto-reply) in the notify email's register, and sendRespondentEmail(),
 * the single door Tasks 3/4/5/8 go through, which enforces the instance's
 * durable daily send ceiling before touching the transport.
 *
 * Email minimization (spec §8): the resume template is FIXED, form title
 * and link only, never respondent content; an OTP code never appears in a
 * subject; every subject passes headerLine().
 */

export type RespondentEmailType = "invite" | "reminder" | "otp" | "resume" | "auto_reply";

interface Rendered {
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
}

/** The form's name as the heading, in the organisation's look; both parts from the same blocks. */
function mail(orgName: string, formName: string, rest: Omit<ComposeInput, "brand" | "title" | "byline">): { html: string; text: string } {
  return composeEmail({ brand: pampasEmailBrand(orgName), title: formName, byline: PAMPAS_BYLINE, ...rest });
}

export function renderInviteEmail(a: { formName: string; orgName: string; link: string }): Rendered {
  const subject = headerLine(`[${a.formName}] You're invited to respond`);
  const line = `${a.orgName} has invited you to fill in "${a.formName}".`;
  return { subject, ...mail(a.orgName, a.formName, { body: [line], action: { url: a.link, label: "Open the form" } }) };
}

/**
 * A reminder can be turned off, so it says how twice: the footer link a person reads, and `List-Unsubscribe`,
 * which puts the same link beside the sender's name in Gmail and Apple Mail. The stop page asks for one press,
 * so the header makes no one-click promise.
 */
export function renderReminderEmail(a: { formName: string; orgName: string; link: string; stopUrl: string }): Rendered {
  const subject = headerLine(`[${a.formName}] A reminder to respond`);
  const line = `A reminder from ${a.orgName}: "${a.formName}" is still waiting for your response.`;
  return {
    subject,
    ...mail(a.orgName, a.formName, {
      body: [line],
      action: { url: a.link, label: "Open the form" },
      footer: [{ label: "Stop these reminders", url: a.stopUrl }],
    }),
    headers: unsubscribeHeaders(a.stopUrl),
  };
}

export function renderOtpEmail(a: { formName: string; orgName: string; code: string }): Rendered {
  const subject = headerLine(`[${a.formName}] Your verification code`); // the code itself NEVER rides in a header
  return {
    subject,
    ...mail(a.orgName, a.formName, {
      body: ["Your verification code:", { code: a.code }, "It expires in 10 minutes. If you didn't request this, ignore it."],
    }),
  };
}

/**
 * The §8 FIXED template: form title + link + when it stops working, no respondent content, no answers. It
 * goes to a respondent, so it carries no Pampas byline. `expiresInDays` is the instance's draft retention
 * (instance_settings.draft_retention_days); absent, its default of 30.
 */
export function renderResumeEmail(a: { formName: string; resumeUrl: string; orgName: string; expiresInDays?: number }): Rendered {
  const subject = headerLine(`[${a.formName}] Continue your response`);
  const days = a.expiresInDays ?? 30;
  const body = [
    `Pick up "${a.formName}" where you left off.`,
    `The link works until the response has gone ${days} ${days === 1 ? "day" : "days"} without a change. After that the saved answers are deleted.`,
  ];
  return {
    subject,
    ...composeEmail({ brand: pampasEmailBrand(a.orgName), title: a.formName, body, action: { url: a.resumeUrl, label: "Continue your response" } }),
  };
}

/**
 * §8 auto-reply: quoted answers ride as PLAIN text (`> Label: text`; the
 * text part is canonical, the html mirrors it escaped in a monospace block)
 * and the rights link is a labelled plain-text URL line. NO anchor tag
 * anywhere in this html, so nothing a respondent typed becomes clickable.
 */
export function renderAutoReplyEmail(a: { formName: string; orgName: string; answers?: Array<{ label: string; text: string }>; rightsUrl?: string; testMode?: boolean }): Rendered {
  // A test-mode response still gets its reply (the preview proves it), marked so nobody takes it for a real one.
  const subject = headerLine(`${a.testMode ? "[Test] " : ""}[${a.formName}] We received your response`);
  const line = `Thank you. ${a.orgName} has received your response to "${a.formName}".`;
  const quoted = a.answers?.length ? a.answers.map((x) => `> ${x.label}: ${x.text}`).join("\n") : undefined;
  const brand = pampasEmailBrand(a.orgName);
  return {
    subject,
    ...mail(a.orgName, a.formName, {
      body: [
        line,
        ...(quoted ? [{ html: `<p style="font-family:ui-monospace,Menlo,monospace;font-size:13px;line-height:1.6;white-space:pre-wrap;margin:0 0 12px;color:${brand.muted}">${escapeHtml(quoted)}</p>`, text: quoted }] : []),
        ...(a.rightsUrl ? [`Manage your response: ${a.rightsUrl}`] : []),
      ],
    }),
  };
}

/**
 * Sends one respondent email under the instance's daily ceiling
 * (instance_settings.email_daily_ceiling, row-absent → 2000). The counter
 * upsert is atomic; it counts attempts including refusals (monotone,
 * harmless). The first refusal of a day flips ceiling_notified and writes
 * one system.email_ceiling audit — §8's owner alert substrate.
 *
 * With no mail service set up (mailConfigured) nothing would leave, so it
 * answers `mail_off` before counting anything and each caller says so
 * instead of "sent".
 */
export async function sendRespondentEmail(
  msg: { to: string; emailType: RespondentEmailType; subject: string; html: string; text: string; headers?: Record<string, string> },
  now = new Date(),
): Promise<{ ok: true } | { ok: false; code: "email_limited" | "mail_off" }> {
  if (!mailConfigured()) return { ok: false, code: "mail_off" };
  const [settings] = await db
    .select({ ceiling: instanceSettings.emailDailyCeiling })
    .from(instanceSettings)
    .limit(1);
  const ceiling = settings?.ceiling ?? 2000;

  const day = now.toISOString().slice(0, 10);
  const [counter] = await db
    .insert(outboundEmailCounters)
    .values({ day, count: 1 })
    .onConflictDoUpdate({
      target: outboundEmailCounters.day,
      set: { count: dsql`${outboundEmailCounters.count} + 1` },
    })
    .returning({ count: outboundEmailCounters.count, ceilingNotified: outboundEmailCounters.ceilingNotified });

  if (counter.count > ceiling) {
    if (!counter.ceilingNotified) {
      // Guarded flip so racing refusals produce exactly one audit per day.
      const flipped = await db
        .update(outboundEmailCounters)
        .set({ ceilingNotified: true })
        .where(and(eq(outboundEmailCounters.day, day), eq(outboundEmailCounters.ceilingNotified, false)))
        .returning({ day: outboundEmailCounters.day });
      if (flipped.length > 0) {
        await writeAudit(db, { actor: { type: "system" }, action: "system.email_ceiling", meta: { ceiling } });
      }
    }
    return { ok: false, code: "email_limited" };
  }

  await sendMail(msg);
  return { ok: true };
}
