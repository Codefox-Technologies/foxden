/**
 * Nothing a person typed is markup here: a page's title and people's names are escaped, and an address is
 * an envelope field, never body text.
 */
import { escapeHtml as escape } from "@codefox/shared/email/html";
import { composeEmail, type EmailBlock } from "@codefox/shared/email/compose";
import { unsubscribeHeaders } from "@codefox/shared/email/envelope";
import { sendResendEmail } from "@codefox/shared/email/resend";
import { emailLink, emailParagraphHtml, productEmailBrand } from "@codefox/shared/email/shell";
import { email } from "@/lib/config/env";
import { sendBySmtp } from "./smtp";

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Extra headers: a member's notice and digest carry `List-Unsubscribe`, pointing at their settings. */
  headers?: Record<string, string>;
  /** Where a reply goes, when it should not go to the sending address (a room's contact). */
  replyTo?: string;
}

export interface SendOptions {
  /** Resend's API (a stand-in in tests). */
  apiUrl?: string;
  idempotencyKey: string;
}

export async function sendMail(mail: Mail, opts: SendOptions): Promise<void> {
  const config = email();
  if (!config) throw new Error("mail is not configured (RESEND_API_KEY or SMTP_URL, and LIBRARY_EMAIL_FROM)");
  // Mail by SMTP (lib/outsiders/smtp.ts): no idempotency key there, so a retry after a lost reply can send twice.
  if (config.backend === "smtp") return sendBySmtp(config, mail);
  // The provider's words go to the job's last error, for an operator; never to a person.
  await sendResendEmail(
    { from: config.from, to: [mail.to], subject: mail.subject, text: mail.text, html: mail.html, ...(mail.headers ? { headers: mail.headers } : {}), ...(mail.replyTo ? { reply_to: mail.replyTo } : {}) },
    { apiKey: config.apiKey, apiUrl: opts.apiUrl, idempotencyKey: opts.idempotencyKey },
  );
}

const BRAND = productEmailBrand("library", { name: "Vulpes Library" });
const IGNORE = "If you did not expect this, you can ignore it.";

function compose(heading: string, body: EmailBlock[], rest: { button?: { href: string; label: string }; footer?: string[] } = {}): { html: string; text: string } {
  return composeEmail({
    brand: BRAND,
    title: heading,
    body,
    ...(rest.button ? { action: { url: rest.button.href, label: rest.button.label } } : {}),
    ...(rest.footer ? { footer: rest.footer } : {}),
    byline: "Vulpes Library",
  });
}

/** A page shared with an address: the link, and that it asks for a code sent here. */
export function shareMail(m: { to: string; sharer: string; title: string; organisation: string; link: string; expires: string | null }): Mail {
  const heading = `${m.sharer} shared "${m.title}" with you`;
  return {
    to: m.to,
    subject: heading,
    ...compose(
      heading,
      [
        `${m.sharer} at ${m.organisation} shared "${m.title}" with you.`,
        "When you open it, a code is sent to this address to check it is you.",
        ...(m.expires ? [`The link works until ${m.expires}.`] : []),
      ],
      { button: { href: m.link, label: "Open it" }, footer: [IGNORE] },
    ),
  };
}

/**
 * It says when a code is asked (lib/rooms/visitor.ts `asksCode`), so nobody meets one they were not told
 * of.
 */
export function roomInviteMail(m: {
  to: string;
  inviter: string;
  room: string;
  organisation: string;
  link: string;
  /** When the link asks for a code: on each visit, the first time on each device, or never (an address typed at an open link). */
  code: "each-visit" | "first-visit" | null;
  expires: string | null;
  /** The room's welcome note, `{first name}` already filled in; null for none. */
  welcome?: string | null;
  contents?: string | null;
  replyTo?: string | null;
}): Mail {
  const heading = `${m.inviter} sent you "${m.room}"`;
  return {
    to: m.to,
    subject: heading,
    ...compose(
      heading,
      [
        // Someone who let themselves in by the room's link has no inviter but the organisation: it is not named twice.
        m.welcome ? m.welcome : `${m.inviter === m.organisation ? m.organisation : `${m.inviter} at ${m.organisation}`} made a room for you: "${m.room}".`,
        ...(m.contents ? [`${m.contents}.`] : []),
        ...(m.code === "each-visit" ? ["Each time you open it, a code is sent to this address to check it is you."] : []),
        ...(m.code === "first-visit" ? ["The first time you open it on a device, a code is sent to this address to check it is you."] : []),
        ...(m.expires ? [`The room is open until ${m.expires}.`] : []),
        "This link is yours; please keep it to yourself.",
      ],
      { button: { href: m.link, label: "Open the room" }, footer: [IGNORE] },
    ),
    ...(m.replyTo ? { replyTo: m.replyTo } : {}),
  };
}

/** A room's gate let someone in: an approver decided. No link: theirs is in their invitation, and is never kept. */
export function gateLetInMail(m: { to: string; approver: string; room: string; organisation: string }): Mail {
  const heading = `You can open the rest of "${m.room}"`;
  return {
    to: m.to,
    subject: heading,
    ...compose(heading, [`${m.approver} at ${m.organisation} let you in. Open the room from the link in your invitation, as before: what was locked is open to you now.`], {
      footer: ["If you did not ask to be let in, you can ignore this email."],
    }),
  };
}

/** To the person who asked and nobody else. */
export function roomAnswerMail(m: { to: string; author: string; room: string; organisation: string; question: string; answer: string; replyTo: string | null; link?: string | null }): Mail {
  const heading = `${m.author} answered your question in "${m.room}"`;
  return {
    to: m.to,
    subject: heading,
    ...(m.replyTo ? { replyTo: m.replyTo } : {}),
    ...compose(heading, [
      "You asked:",
      { quote: m.question },
      `${m.author} at ${m.organisation} answered:`,
      m.answer,
      "The answer is in the room too, beside your question.",
      ...(m.replyTo ? ["Reply to this email to write back."] : []),
    ], m.link ? { button: { href: m.link, label: "Open the room" } } : {}),
  };
}

/** A verification code. */
export function codeMail(m: { to: string; code: string; title: string; organisation: string; minutes: number }): Mail {
  const life = `${m.minutes} minute${m.minutes === 1 ? "" : "s"}`;
  return {
    to: m.to,
    subject: `${m.code} is your code for "${m.title}"`,
    ...compose("Your code", [
      `Enter this code to open "${m.title}" from ${m.organisation}:`,
      { code: m.code },
      `It works for ${life}. If you did not ask for it, you can ignore this email.`,
    ]),
  };
}

/** Somebody at a client let in at the client door. No code: they ask for one there. */
export function doorInviteMail(m: { to: string; name: string; by: string; organisation: string; link: string }): Mail {
  const heading = `${m.by} gave you a place at ${m.organisation}`;
  return {
    to: m.to,
    subject: heading,
    ...compose(
      heading,
      [`Hello ${m.name.trim().split(/\s+/)[0]}, what ${m.organisation} shares with you is now in one place.`, `Sign in with this address, ${m.to}. There is no password: a code is sent here each time you sign in on a new device.`],
      { button: { href: m.link, label: "Open it" }, footer: [IGNORE] },
    ),
  };
}

export function doorCodeMail(m: { to: string; code: string; organisation: string; minutes: number }): Mail {
  return {
    to: m.to,
    subject: `${m.code} is your code for ${m.organisation}`,
    ...compose("Your code", [`Enter this code to see what ${m.organisation} shares with you:`, { code: m.code }, `It works for ${m.minutes} minute${m.minutes === 1 ? "" : "s"}. If you did not ask for it, somebody typed your address: ignore this email, and give the code to nobody.`]),
  };
}

export function noticeMail(m: { to: string; title: string; body: string | null; link: string; organisation: string; settings?: string }): Mail {
  return {
    to: m.to,
    subject: m.title,
    ...compose(m.title, m.body?.trim() ? [m.body.trim()] : [], {
      button: { href: m.link, label: "Open" },
      footer: [`Vulpes Library at ${m.organisation} sends these as you chose. Choose what you get, and when, in the bell's settings in Vulpes.`],
    }),
    ...(m.settings ? { headers: unsubscribeHeaders(m.settings) } : {}),
  };
}

export interface DigestGroup {
  name: string;
  entries: Array<{ title: string; body: string | null; link: string }>;
}

export function digestMail(m: {
  to: string;
  organisation: string;
  groups: DigestGroup[];
  total: number;
  inbox: string;
  settings: string;
  schedule: { digestHour: number; timeZone: string };
}): Mail {
  const listed = m.groups.reduce((n, g) => n + g.entries.length, 0);
  const subject = `Your Vulpes digest: ${m.total} update${m.total === 1 ? "" : "s"}`;
  const when = `each day at ${String(m.schedule.digestHour).padStart(2, "0")}:00 (${m.schedule.timeZone})`;
  const entryHtml = (e: DigestGroup["entries"][number]) => `${emailLink(BRAND, e.link, escape(e.title))}${e.body ? `<br>${escape(e.body)}` : ""}`;
  const groups: EmailBlock[] = m.groups.map((g) => ({
    html: emailParagraphHtml(BRAND, `<strong>${escape(g.name)}</strong><br>${g.entries.map(entryHtml).join("<br>")}`),
    text: [g.name, ...g.entries.flatMap((e) => [`- ${e.title}`, ...(e.body ? [`  ${e.body}`] : []), `  ${e.link}`])].join("\n"),
  }));
  return {
    to: m.to,
    subject,
    ...compose("Your digest", [...groups, ...(m.total > listed ? [`And ${m.total - listed} more in your inbox.`] : [])], {
      button: { href: m.inbox, label: "Open your inbox" },
      footer: [`Vulpes Library at ${m.organisation} sends this ${when}. Choose what you get in it, or turn it off, in the bell's settings in Vulpes.`],
    }),
    headers: unsubscribeHeaders(m.settings),
  };
}
