import { resolvePiping, type Field, type FormDefinition } from "@codefoxai/pampas-core";
import { escapeHtml } from "@codefox/shared/email/html.ts";
import type { WorkspaceBrand } from "@codefox/shared/contracts/workspace-profile.ts";
import { composeEmail } from "@codefox/shared/email/compose.ts";
import { subjectLine } from "@codefox/shared/email/envelope.ts";
import { bylineText, emailLink, emailNote, emailParagraph, emailShell, productEmailBrand, resolveEmailBrand, type EmailBrand } from "@codefox/shared/email/shell.ts";
import { formatDateTime } from "@codefox/shared/format";
import { workspaceBrand } from "@/lib/config/org";
export { escapeHtml };

/**
 * The look every Pampas mail wears: the organisation's name over the product's own den paper and accent, and the
 * company's logo and colour from Codefox Admin where it has set them.
 * `company` is a parameter so the function stays pure; callers take the default.
 */
export function pampasEmailBrand(orgName: string, company: WorkspaceBrand | null = workspaceBrand()): EmailBrand {
  const product = productEmailBrand("pampas", { name: orgName, descriptor: "Pampas Forms" });
  return company ? resolveEmailBrand({ accent: company.accent, logoUrl: company.logoUrl }, product) : product;
}

/** The last footer line of every Pampas mail: "Sent with Pampas Forms, by Codefox". */
export const PAMPAS_BYLINE = "Pampas Forms";

/** One printable, injection-safe line for a subject: the suite's `subjectLine`, under the name Pampas' callers use. */
export const headerLine = (s: string): string => subjectLine(s);

/** "20 Aug 2026, 10:00 UTC": a moment as a person reads it. A mail has no viewer's time zone to use. */
function when(d: Date | null): string {
  return d ? formatDateTime(d, { timeZone: "UTC", zone: true }) : "";
}

export interface Rendered {
  subject: string;
  html: string;
  text: string;
}

export interface AnswerLine {
  fieldId: string;
  fieldKey: string;
  value: unknown;
  text: string | null;
}

/**
 * One uploaded file as the notify email sees it (§8): `attach: true` rides as
 * a real attachment (no body line); otherwise the body carries a signed link
 * when `url` is set, or "name (expired)" when it is null.
 */
export interface NotifyFile {
  fieldKey: string;
  name: string;
  size: number;
  url: string | null;
  attach: boolean;
}

export function renderNotifyEmail(a: {
  form: { id: string; name: string };
  definition: Pick<FormDefinition, "fields">;
  response: { id: string; submittedAt: Date | null };
  answers: AnswerLine[];
  subjectTemplate?: string;
  orgName: string;
  deepLink: string;
  files?: NotifyFile[];
}): { subject: string; html: string; text: string } {
  const fieldsByKey = new Map(a.definition.fields.map((f) => [f.key, f as Field]));
  const answers = Object.fromEntries(a.answers.map((x) => [x.fieldId, x.value as never]));
  const scope = { answers, fieldsByKey, variables: {}, hidden: {} };
  const subjectBody = headerLine(resolvePiping(a.subjectTemplate ?? "New response", scope)) || "New response";
  const subject = headerLine(`[${a.form.name}] ${subjectBody}`);
  const rows = a.definition.fields
    .filter((f) => f.type !== "statement" && f.type !== "section")
    .map((f) => ({ label: f.label, text: a.answers.find((x) => x.fieldId === f.id)?.text ?? "" }));
  const received = when(a.response.submittedAt);
  // Attached files need no body line (the mail client shows them); everything
  // else is a signed link while servable, "name (expired)" once it is not.
  const bodyFiles = (a.files ?? []).filter((f) => !f.attach);
  const brand = pampasEmailBrand(a.orgName);
  const filesHtml = bodyFiles.length
    ? `<ul style="margin:16px 0 0;padding-left:20px;font-size:14px;color:${brand.ink}">${bodyFiles.map((f) => `<li style="padding:2px 0">${f.url ? emailLink(brand, f.url, escapeHtml(f.name)) : `${escapeHtml(f.name)} (expired)`}</li>`).join("")}</ul>`
    : "";
  const filesText = bodyFiles.length
    ? `\n\n${bodyFiles.map((f) => (f.url ? `${f.name}: ${f.url}` : `${f.name} (expired)`)).join("\n")}`
    : "";
  const table = `<table style="border-collapse:collapse;width:100%;font-size:14px">${rows.map((r) => `<tr><td style="padding:8px 12px 8px 0;vertical-align:top;color:${brand.muted};white-space:nowrap">${escapeHtml(r.label)}</td><td style="padding:8px 0;vertical-align:top;color:${brand.ink};white-space:pre-wrap">${escapeHtml(r.text)}</td></tr>`).join("")}</table>`;
  const html = emailShell({
    brand,
    title: a.form.name,
    bodyHtml: `${table}${filesHtml}${received ? `<div style="margin:16px 0 0">${emailNote(brand, `Received ${received}`)}</div>` : ""}`,
    action: { url: a.deepLink, label: "Open this response" },
    byline: PAMPAS_BYLINE,
  });
  const text = `${rows.map((r) => `${r.label}: ${r.text}`).join("\n")}${filesText}\n\n${received ? `Received ${received}\n\n` : ""}Open this response: ${a.deepLink}\n\n${bylineText(PAMPAS_BYLINE)}\n`;
  return { subject, html, text };
}

/**
 * Digest fold (§8, ruling 8): a ledger of the destination's folded
 * deliveries — one line per response (submit time + deep link) and NOTHING
 * from answers. A digest is a ledger, not a data dump — and it keeps the
 * render answer-free.
 */
export function renderDigestEmail(a: {
  formName: string;
  orgName: string;
  count: number;
  rows: Array<{ responseId: string; submittedAt: Date | null; deepLink: string }>;
}): Rendered {
  const subject = headerLine(`[${a.formName}] ${a.count} new response${a.count === 1 ? "" : "s"}`);
  const line = `${a.count} new response${a.count === 1 ? "" : "s"} since the last digest.`;
  const brand = pampasEmailBrand(a.orgName);
  const list = `<ul style="margin:16px 0 0;padding-left:20px;font-size:14px;color:${brand.ink}">${a.rows.map((r) => `<li style="padding:2px 0">${emailLink(brand, r.deepLink, escapeHtml(when(r.submittedAt) || "Open the response"))}</li>`).join("")}</ul>`;
  const html = emailShell({ brand, title: a.formName, bodyHtml: emailParagraph(brand, line) + list, byline: PAMPAS_BYLINE });
  const text = `${line}\n\n${a.rows.map((r) => `${when(r.submittedAt)}: ${r.deepLink}`.replace(/^: /, "")).join("\n")}\n\n${bylineText(PAMPAS_BYLINE)}\n`;
  return { subject, html, text };
}

/**
 * Owner daily digest (§8, rulings 8/9): the operator's once-a-day rollup —
 * dead deliveries, respondent deletions, the email ceiling, soft-limit
 * trips, and the upload-quota warning. Sections render only when
 * non-empty; counts and form names only, never respondent content.
 */
export function renderOwnerDigestEmail(a: {
  orgName: string;
  baseUrl: string;
  dead: Array<{ formName: string; type: string; count: number }>;
  deletes: number;
  ceiling: boolean;
  softLimits: string[];
  quotaPct: number | null;
}): Rendered {
  const subject = headerLine(`[${a.orgName}] Pampas daily digest`);
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const sections: Array<{ title: string; lines: string[] }> = [];
  if (a.dead.length > 0) {
    sections.push({
      title: "Deliveries that stopped",
      lines: [
        ...a.dead.map((d) => `${d.formName} (${d.type}): ${count(d.count, "delivery", "deliveries")} stopped after every retry failed.`),
        `Check each form's destinations: ${a.baseUrl}/forms`,
      ],
    });
  }
  if (a.deletes > 0) sections.push({ title: "Responses deleted", lines: [`Respondents deleted ${count(a.deletes, "response", "responses")} of their own.`] });
  if (a.ceiling) sections.push({ title: "Daily email limit", lines: ["The daily limit on email to respondents was reached, so some were not sent."] });
  if (a.softLimits.length > 0) sections.push({ title: "Busy forms", lines: a.softLimits.map((name) => `${name} took more than 100 responses in an hour, so it now asks respondents for a captcha.`) });
  if (a.quotaPct !== null) sections.push({ title: "Upload storage", lines: [`Files uploaded to responses that were never submitted fill ${a.quotaPct}% of the space this server allows.`] });
  const mail = composeEmail({
    brand: pampasEmailBrand(a.orgName),
    title: "Daily digest",
    body: sections.flatMap((s) => [{ heading: s.title }, ...s.lines]),
    action: { url: `${a.baseUrl}/activity`, label: "Open the activity log" },
    byline: PAMPAS_BYLINE,
  });
  return { subject, ...mail };
}

export type NoticeEvent = "response.submitted" | "recipient.completed" | "response.spam" | "delivery.failed" | "form.full" | "form.busy";

const NOTICE_FOOTER = "You chose to get this by email. Change that from the bell in the sidebar, under Notification settings.";

/**
 * The bell's news by email (lib/notifications/service.ts), for a person who chose "At once" for its topic in the
 * notification settings: what happened, on which form, and a link to it. Form names only, never a respondent's
 * answers or name, so a mailbox holds no more than the feed's own sentence.
 */
export function renderNoticeEmail(a: {
  event: NoticeEvent;
  formName: string;
  orgName: string;
  url: string;
  /** For a failed delivery: the destination's kind in words ("Webhook"). */
  destination?: string | null;
}): Rendered {
  const { headline, line } = noticeWords(a.event, a.formName, a.destination || "A destination");
  const subject = headerLine(`[${a.formName}] ${headline}`);
  const mail = composeEmail({
    brand: pampasEmailBrand(a.orgName),
    title: headline,
    preheader: line,
    body: [line],
    action: { url: a.url, label: "Open in Pampas" },
    footer: [NOTICE_FOOTER],
    byline: PAMPAS_BYLINE,
  });
  return { subject, ...mail };
}

function noticeWords(event: NoticeEvent, form: string, destination: string): { headline: string; line: string } {
  switch (event) {
    case "response.submitted":
      return { headline: "New response", line: `${form} has a new response.` };
    case "recipient.completed":
      return { headline: "An invited person completed the form", line: `Someone you invited completed ${form}.` };
    case "response.spam":
      return { headline: "Response held as suspected spam", line: `A response to ${form} was held as suspected spam.` };
    case "delivery.failed":
      return { headline: "A delivery failed", line: `${destination} gave up on a delivery for ${form}.` };
    case "form.full":
      return { headline: "The form reached its response limit", line: `${form} reached its response limit and stopped taking responses.` };
    case "form.busy":
      return { headline: "The form now asks for a captcha", line: `${form} took more than 100 responses in an hour, so it now asks respondents for a captcha.` };
  }
}
