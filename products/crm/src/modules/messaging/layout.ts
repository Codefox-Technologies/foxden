import { DEN } from "@codefox/shared/email/brand-tokens.ts";
import { composeEmail, type ComposeInput, type EmailBlock } from "@codefox/shared/email/compose.ts";
import { formatSender, subjectLine, unsubscribeHeaders } from "@codefox/shared/email/envelope.ts";
import { escapeHtml } from "@codefox/shared/email/html.ts";
import { emailLink, emailParagraphHtml, productEmailBrand, type EmailBrand } from "@codefox/shared/email/shell.ts";

/**
 * `staffMail` goes to this instance's own people in Fennec's look. `clientMail` speaks for the client to
 * their own partner, so it wears the client's name and nothing of ours: no product mark, no accent, no
 * byline.
 */
export { formatSender, subjectLine, unsubscribeHeaders };
export type { EmailBlock };

type Words = Omit<ComposeInput, "brand" | "byline">;

export function staffMail(words: Words): { html: string; text: string } {
  return composeEmail({ ...words, brand: productEmailBrand("fennec", { name: "Fennec" }), byline: "Fennec" });
}

function clientBrand(company: string): EmailBrand {
  return {
    ...productEmailBrand("fennec", { name: company, look: "paper" }),
    accent: DEN.ink,
    onAccent: DEN.surface,
    link: DEN.ink,
    eyebrow: DEN.muted,
  };
}

/** `company` is the client's name, never ours. */
export function clientMail(company: string, words: Words): { html: string; text: string } {
  return composeEmail({ ...words, brand: clientBrand(company) });
}

export function clientLinkLine(company: string, lead: string, url: string, tail: string, text: string): EmailBlock {
  const brand = clientBrand(company);
  return { html: emailParagraphHtml(brand, `${escapeHtml(lead)} ${emailLink(brand, url, escapeHtml(url))} ${escapeHtml(tail)}`), text };
}
