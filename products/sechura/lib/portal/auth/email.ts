import type { MailMessage } from "@codefox/shared/email/transport.ts";
import { portalInSentence, portalShort, type PortalWordsSetting } from "../words";

/**
 * The URL is always built from a resolved portal origin, never from a request's Host header, and every
 * variable is escaped. The link, how long it lasts and what to do if it was unexpected are always the
 * portal's own words.
 */
const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]!);
const paragraph = (s: string) => `<p>${escapeHtml(s).replace(/\n/g, "<br>")}</p>`;

export function portalLinkMessage(input: { to: string; url: string; kind: "sign_in" | "invite"; firm: string; words?: PortalWordsSetting }): MailMessage {
  const firm = input.firm || "your supplier";
  const w = input.words;
  const invite = input.kind === "invite";
  const subject = invite ? `${firm} invited you to their ${portalInSentence(w)}` : `Your ${firm} ${portalShort(w)} sign-in link`;
  const lead = invite ? (w?.invite ?? `${firm} invited you to their ${portalInSentence(w)}. Open it here:`) : `Sign in to the ${firm} ${portalInSentence(w)}:`;
  const terms = invite ? "The link works once and lasts 7 days. After that, ask for a new one from the sign-in page." : "The link works once and expires in 15 minutes.";
  const tail = "If you didn't expect this, ignore this email.";
  const signoff = w?.signoff ? [w.signoff] : [];
  return {
    to: input.to, emailType: invite ? "portal_invite" : "portal_link", subject,
    text: [lead, input.url, ...signoff, `${terms} ${tail}`].join("\n\n"),
    html: `${paragraph(lead)}<p><a href="${escapeHtml(input.url)}">${invite ? `Open the ${portalShort(w)}` : "Sign in"}</a></p>${signoff.map(paragraph).join("")}<p>${escapeHtml(terms)} ${escapeHtml(tail)}</p>`,
  };
}
