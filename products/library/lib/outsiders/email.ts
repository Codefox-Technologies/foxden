/**
 * Mail to a person outside (design §8.4, §11.3): a share's link, a room's invitation, a verification code,
 * and an admin's test message; and to a member, a room's alert (§9), a notice at once and
 * the daily digest (§9). Sent through Resend while `email()` is set (lib/config/env.ts). Only the delivery lane sends
 * (lib/outbox/handlers/email.ts); the app enqueues.
 *
 * Sent through the suite's Resend driver (`@codefox/shared/email/resend`, one `fetch`, no package). Each
 * message carries the job's id as Resend's `Idempotency-Key`, so a retry after a reply that never arrived
 * is not a second mail.
 *
 * **Nothing a person typed is markup here.** A page's title, a sharer's name and an organisation's name
 * are escaped; an address is an envelope field, never body text; the only other parts are a link this
 * server built and a code it made.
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

/** Sends one mail, or throws to be tried again (the lane's rule). */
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

/**
 * The one look every mail here has: the suite's mail (`composeEmail`, @codefox/shared/email) in Library's own
 * look. The HTML and the text part come from the same blocks, so they say the same thing.
 */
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
 * A room's invitation (§11.3; rooms redesign §6): who sent it and the room, the welcome note with their first name,
 * the button, what is in it and what opens later, whether a code is asked each visit and when it closes, that the
 * link is theirs, and replies to the room's contact.
 */
export function roomInviteMail(m: {
  to: string;
  inviter: string;
  room: string;
  organisation: string;
  link: string;
  verify: boolean;
  expires: string | null;
  /** The room's welcome note, `{first name}` already filled in; null for none. */
  welcome?: string | null;
  /** "5 items; 2 open after you accept the NDA". */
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
        ...(m.verify ? ["Each time you open it, a code is sent to this address to check it is you."] : []),
        ...(m.expires ? [`The room is open until ${m.expires}.`] : []),
        "This link is yours; please keep it to yourself.",
      ],
      { button: { href: m.link, label: "Open the room" }, footer: [IGNORE] },
    ),
    ...(m.replyTo ? { replyTo: m.replyTo } : {}),
  };
}

/** A room's gate let someone in (§11.4): an approver decided. No link: theirs is in their invitation, and is never kept. */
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

/**
 * An answer to a visitor's question (0045): the question as they asked it and the answer, to the person who
 * asked and nobody else. A named person's own link is in their invitation, so it is not repeated; a room anyone with
 * its link opens has no invitation, so `link` is the room's link, the way back to the answer beside the question.
 * A reply goes to the room's contact.
 */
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

/** A verification code (§11.3). */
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

/** Settings' test message, to the admin who asked. */
export function testMail(m: { to: string; organisation: string }): Mail {
  return {
    to: m.to,
    subject: "A test message from Vulpes Library",
    ...compose("Vulpes Library can send mail", [`Vulpes Library at ${m.organisation} can send mail. Codes and shared links will reach people from this address.`]),
  };
}

/**
 * A notice to a member at once (§9): what happened, more if there is, one link to
 * it, and where to change what they get (also as `List-Unsubscribe`, which opens their settings).
 */
export function noticeMail(m: { to: string; title: string; body: string | null; link: string; organisation: string; settings?: string }): Mail {
  return {
    to: m.to,
    subject: m.title,
    ...compose(m.title, m.body?.trim() ? [m.body.trim()] : [], {
      button: { href: m.link, label: "Open in Vulpes" },
      footer: [`Vulpes Library at ${m.organisation} sends these as you chose. Choose what you get, and when, in Vulpes, Settings, Notifications.`],
    }),
    ...(m.settings ? { headers: unsubscribeHeaders(m.settings) } : {}),
  };
}

export interface DigestGroup {
  /** A space's name, or what the entries share ("Shared with you", "Rooms"). */
  name: string;
  entries: Array<{ title: string; body: string | null; link: string }>;
}

/**
 * The daily digest (§9): what happened since the last one, grouped by space, each
 * entry a line linked to where it happened, one button to the inbox, and when it comes and where to
 * change that (also as `List-Unsubscribe`).
 */
export function digestMail(m: {
  to: string;
  organisation: string;
  groups: DigestGroup[];
  /** Every entry it carries, listed or not. */
  total: number;
  inbox: string;
  settings: string;
  schedule: { digest: "daily" | "weekdays" | "off"; digestHour: number; timeZone: string };
}): Mail {
  const listed = m.groups.reduce((n, g) => n + g.entries.length, 0);
  const subject = `Your Vulpes digest: ${m.total} update${m.total === 1 ? "" : "s"}`;
  const when = `${m.schedule.digest === "weekdays" ? "each weekday" : "each day"} at ${String(m.schedule.digestHour).padStart(2, "0")}:00 (${m.schedule.timeZone})`;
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
      footer: [`Vulpes Library at ${m.organisation} sends this ${when}. Change it, or turn it off, in Vulpes, Settings, Notifications.`],
    }),
    headers: unsubscribeHeaders(m.settings),
  };
}

/** A room's alert to its owner (§9): what happened, the visitor's words if they asked, and where to see it (its activity, or the room). */
export function alertMail(m: { to: string; title: string; body: string | null; link: string; organisation: string }): Mail {
  return {
    to: m.to,
    subject: m.title,
    ...compose(m.title, m.body?.trim() ? [m.body.trim()] : [], {
      button: { href: m.link, label: new URL(m.link).pathname.endsWith("/activity") ? "See the room's activity" : "Open the room" },
      footer: [`Vulpes Library at ${m.organisation} sends these for the rooms you own. Choose which you get in Vulpes, Settings, Notifications.`],
    }),
  };
}
