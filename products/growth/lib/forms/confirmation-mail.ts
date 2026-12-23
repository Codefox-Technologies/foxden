import { composeEmail } from "@codefox/shared/email/compose.ts";
import { LINK_FALLBACK, resolveEmailBrand } from "@codefox/shared/email/shell.ts";
import { contentEmailBrand } from "@/lib/design/palette";
import { FORM_LIMITS, topicList } from "./words";

/** In the company's brand, never Growth's own accent, with no byline: it speaks for the company to its own people. */

export interface ConfirmationInput {
  company: string;
  accent: string | null;
  logoUrl: string | null;
  topics: readonly string[];
  email: string;
  url: string;
  extra?: readonly string[];
  /**
   * A single opt-in sign-up's proof: the address is subscribed already, and the link proves only what waits (`fills`:
   * the details typed and the form's tags, for a contact that was already here; and `extra`).
   */
  proof?: { fills: boolean; madeAt: Date; through: string };
}


function whenUtc(at: Date): string {
  const day = at.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });
  return `${day} at ${time} UTC`;
}

export function confirmationMail(input: ConfirmationInput): { subject: string; html: string; text: string } {
  const topics = topicList(input.topics);
  if (input.proof) {
    const { html, text } = composeEmail({
      brand: resolveEmailBrand({ name: input.company, accent: input.accent, logoUrl: input.logoUrl }, contentEmailBrand(input.company)),
      preheader: "One press confirms it was you.",
      title: "Was this you?",
      body: [
        `Someone signed up for ${topics} from ${input.company}, at ${input.email}, on ${whenUtc(input.proof.madeAt)}, through ${input.proof.through}, and you get it. Press the button only if it was you.`,
        ...(input.proof.fills ? ["It then adds the details given on the form to what we hold about you, where nothing is held yet."] : []),
        ...(input.extra ?? []),
        "If it was not you, ignore this email: none of that happens. You can unsubscribe with the link in any of our emails.",
      ],
      action: { url: input.url, label: "It was me", fallbackLabel: LINK_FALLBACK },
      footer: [`The link works for ${FORM_LIMITS.confirmDays} days.`, `${input.company} sent this because this address was entered on their sign-up form.`],
    });
    return { subject: `Did you sign up with ${input.company}?`, html, text };
  }
  const { html, text } = composeEmail({
    brand: resolveEmailBrand({ name: input.company, accent: input.accent, logoUrl: input.logoUrl }, contentEmailBrand(input.company)),
    preheader: `One press confirms your sign-up to ${topics}.`,
    title: "Confirm your sign-up",
    body: [
      `You signed up for ${topics} from ${input.company}, at ${input.email}. Press the button to confirm the address is yours.`,
      ...(input.extra ?? []),
      "If it was not you, ignore this email. Nothing more will be sent to you.",
    ],
    action: { url: input.url, label: "Confirm my sign-up", fallbackLabel: LINK_FALLBACK },
    footer: [`The link works for ${FORM_LIMITS.confirmDays} days.`, `${input.company} sent this because this address was entered on their sign-up form.`],
  });
  return { subject: `Confirm your sign-up to ${input.company}`, html, text };
}

