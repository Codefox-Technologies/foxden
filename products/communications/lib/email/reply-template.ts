import { escapeHtml } from "@codefox/shared/email/html";
import { DEN } from "@codefox/shared/email/brand-tokens";
import { FONT_BODY, LINK_FALLBACK, bylineText, emailParagraphHtml, emailShell, productEmailBrand, resolveEmailBrand, type EmailBrand } from "@codefox/shared/email/shell";
export { escapeHtml };

/** The last footer line: "Sent with Culpeo Agent, by Codefox". */
export const BYLINE = "Culpeo Agent";

// The reply email: what a visitor who left the chat receives when the team (or the agent) answers. The layout is the
// suite's one email shell (`@codefox/shared/email/shell`) wearing the inbox's own accent; the plain-text part says
// everything the HTML says. Nothing here reads the database or the environment.
export type ReplyEmailInput = {
  title: string; // the inbox's chat title, e.g. "Ask Acme University"
  tagline: string; // the chat header's second line
  logoUrl: string | null; // an absolute https URL; data: URLs are stripped by most mail clients
  accent: string; // #RRGGBB, the widget accent
  ink: string; // text colour that passes contrast on the accent
  contactName: string;
  visitorMessage: string; // the visitor's latest message the replies answer
  replies: { authorName: string; body: string; attachments: number; agentAuthored: boolean }[]; // oldest first
  moreCount: number; // replies not shown above
  resumeUrl: string;
  unsubscribeUrl: string;
};

const MAX_BODY = 1_500;
// Replies quoted in one email; any older ones are counted, not quoted.
export const REPLIES_SHOWN = 5;

function clip(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1).trimEnd()}…` : trimmed;
}

// "MARCO MENDES" and "marco" both greet as "Marco"; a name typed in mixed case is left as typed.
function firstName(name: string): string {
  const first = name.trim().split(/\s+/)[0] ?? "";
  if (first === first.toUpperCase() || first === first.toLowerCase()) return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
  return first;
}

function paragraphs(value: string, max: number): string {
  return escapeHtml(clip(value, max)).replace(/\r?\n/g, "<br>");
}

function avatar(input: ReplyEmailInput, reply: ReplyEmailInput["replies"][number], brand: EmailBrand): string {
  if (reply.agentAuthored && input.logoUrl) {
    return `<img src="${escapeHtml(input.logoUrl)}" width="32" height="32" alt="" style="display:block;width:32px;height:32px;border-radius:16px;border:0;object-fit:cover;">`;
  }
  const initial = escapeHtml((reply.authorName.trim().charAt(0) || "?").toUpperCase());
  return `<table role="presentation" cellpadding="0" cellspacing="0"><tr><td width="32" height="32" align="center" valign="middle" style="width:32px;height:32px;border-radius:16px;background:${brand.accent};color:${brand.onAccent};font-family:${FONT_BODY};font-size:14px;font-weight:700;">${initial}</td></tr></table>`;
}

export function renderReplyEmail(input: ReplyEmailInput): { subject: string; html: string; text: string } {
  const count = input.replies.length + input.moreCount;
  const authors = [...new Set(input.replies.map((reply) => reply.authorName))];
  const single = count === 1 ? authors[0] : undefined;
  const topic = clip(input.visitorMessage.replace(/\s+/g, " "), 60);
  const subject = single ? `${single} from ${input.title} replied to your message` : `${count} new replies from ${input.title}`;
  const heading = single ? `${single} replied to your message` : `You have ${count} new replies`;
  const name = firstName(input.contactName);
  const greeting = name ? `Hi ${name},` : "Hi,";
  const lead = single
    ? `There's a new reply in your conversation with ${input.title}. You can read it below and carry on where you left off.`
    : `There are new replies in your conversation with ${input.title}. You can read them below and carry on where you left off.`;
  const preheader = clip(input.replies[input.replies.length - 1]?.body.replace(/\s+/g, " ") ?? "", 110);
  const imageNote = (n: number) => `${n === 1 ? "1 image" : `${n} images`} attached. Open the conversation to view`;

  const brand = resolveEmailBrand(
    { name: input.title, accent: input.accent, onAccent: input.ink, logoUrl: input.logoUrl },
    { ...productEmailBrand("communications", { name: input.title }), ...(input.tagline ? { descriptor: input.tagline } : {}) },
  );
  const { ink: INK, muted: MUTED, faint: FAINT } = brand;

  const replyBlocks = input.replies.map((reply) => `
            <tr><td style="padding:0 0 20px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td width="32" valign="top" style="padding-right:12px;">${avatar(input, reply, brand)}</td>
                  <td valign="top" style="font-family:${FONT_BODY};">
                    <p style="margin:6px 0 6px;font-size:14px;font-weight:700;color:${INK};">${escapeHtml(reply.authorName)}</p>
                    <p style="margin:0;font-size:15px;line-height:1.6;color:${INK};">${paragraphs(reply.body, MAX_BODY)}</p>
                    ${reply.attachments ? `<p style="margin:10px 0 0;font-size:13px;color:${MUTED};">${imageNote(reply.attachments)}</p>` : ""}
                  </td>
                </tr>
              </table>
            </td></tr>`).join("");
  const more = input.moreCount
    ? `<tr><td style="padding:0 0 20px 44px;font-family:${FONT_BODY};font-size:14px;color:${MUTED};">+ ${input.moreCount} earlier ${input.moreCount === 1 ? "reply" : "replies"} in the conversation</td></tr>`
    : "";
  const label = (value: string) => `<p style="margin:0 0 8px;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:${FAINT};">${value}</p>`;

  const bodyHtml = `${emailParagraphHtml(brand, escapeHtml(greeting))}${emailParagraphHtml(brand, escapeHtml(lead))}
            ${input.visitorMessage.trim() ? `<div style="margin:12px 0 24px;">
              ${label("You wrote")}
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
                <td style="background:${DEN.ground};border-radius:12px;padding:12px 16px;font-size:14px;line-height:1.55;color:${MUTED};">${paragraphs(input.visitorMessage, 400)}</td>
              </tr></table>
            </div>` : ""}
            ${label(count === 1 ? "Reply" : "Replies")}
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${replyBlocks}${more}</table>
            <p style="margin:0;font-size:13px;line-height:1.55;color:${MUTED};">This button opens your conversation on any device for the next 30 days, no sign-in needed. Keep this email to yourself: anyone with the link can read the conversation.</p>`;

  const html = emailShell({
    brand,
    preheader,
    title: heading,
    bodyHtml,
    action: { url: input.resumeUrl, label: "View and reply", fallbackLabel: LINK_FALLBACK },
    width: 580,
    footer: [
      "Please don't reply to this email. Replies to it aren't read, so continue in the chat instead.",
      `You're getting this because you gave your email address in the ${input.title} chat.`,
      { label: "Stop reply emails", url: input.unsubscribeUrl },
    ],
    byline: BYLINE,
  });

  const textReplies = input.replies.map((reply) => {
    const attachment = reply.attachments ? `\n[${imageNote(reply.attachments)}]` : "";
    return `${reply.authorName}:\n${clip(reply.body, MAX_BODY)}${attachment}`;
  }).join("\n\n");
  const text = [
    `${input.title}`,
    "",
    heading,
    "",
    greeting,
    lead,
    ...(input.visitorMessage.trim() ? ["", `You wrote: “${topic}”`] : []),
    "",
    textReplies,
    ...(input.moreCount ? ["", `+ ${input.moreCount} earlier in the conversation.`] : []),
    "",
    `View and reply: ${input.resumeUrl}`,
    "(opens your conversation on any device for the next 30 days; anyone with this link can read it)",
    "",
    "Please don't reply to this email. Replies to it aren't read.",
    `Stop reply emails: ${input.unsubscribeUrl}`,
    "",
    bylineText(BYLINE),
  ].join("\n");

  return { subject, html, text };
}
