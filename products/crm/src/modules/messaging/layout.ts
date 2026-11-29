import { DEN } from "@codefox/shared/email/brand-tokens.ts";
import { composeEmail, type ComposeInput, type EmailBlock } from "@codefox/shared/email/compose.ts";
import { formatSender, subjectLine, unsubscribeHeaders } from "@codefox/shared/email/envelope.ts";
import { escapeHtml } from "@codefox/shared/email/html.ts";
import { emailLink, emailParagraphHtml, productEmailBrand, type EmailBrand } from "@codefox/shared/email/shell.ts";

/**
 * Fennec's mail, over the suite's one composer (`composeEmail`: the HTML and the text part from the same
 * blocks, on the one branded layout). Two looks, because Fennec mails two kinds of reader:
 *
 * - `staffMail`: a notice or an alert to this instance's own people. Fennec's look, and the suite's byline.
 * - `clientMail`: a mail that speaks for the client to their own partner. It wears the client's name, an ink
 *   button and nothing of ours: no product mark, no accent, no byline (the canon).
 *
 * The envelope helpers are re-exported so a partner-facing module takes them from here and names no vendor.
 */
export { formatSender, subjectLine, unsubscribeHeaders };
export type { EmailBlock };

type Words = Omit<ComposeInput, "brand" | "byline">;

/** To our own side: what happened, and the way back to the record. */
export function staffMail(words: Words): { html: string; text: string } {
  return composeEmail({ ...words, brand: productEmailBrand("fennec", { name: "Fennec" }), byline: "Fennec" });
}

/** The client's own look: their name over a white card on paper, the one action in ink. */
function clientBrand(company: string): EmailBrand {
  return {
    ...productEmailBrand("fennec", { name: company, look: "paper" }),
    accent: DEN.ink,
    onAccent: DEN.surface,
    link: DEN.ink,
    eyebrow: DEN.muted,
  };
}

/** From the client to their partner. `company` is the client's name, never ours. */
export function clientMail(company: string, words: Words): { html: string; text: string } {
  return composeEmail({ ...words, brand: clientBrand(company) });
}

/** A sentence in the client's look with an address in the middle of it, linked in the HTML and spelled out in the text. */
export function clientLinkLine(company: string, lead: string, url: string, tail: string, text: string): EmailBlock {
  const brand = clientBrand(company);
  return { html: emailParagraphHtml(brand, `${escapeHtml(lead)} ${emailLink(brand, url, escapeHtml(url))} ${escapeHtml(tail)}`), text };
}
