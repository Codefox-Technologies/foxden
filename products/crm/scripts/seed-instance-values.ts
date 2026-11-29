/**
 * The seeded instance's own commercial values and email wording, which
 * `seed.ts` writes: its partner commission settings, its expected commission
 * rate, and its English email templates. The values here are examples: change
 * them to your own before seeding an instance, or set them afterwards in
 * Settings.
 */

/** `partner_commission_pool_pct`, `partner_terms_note` and `expected_commission_pct`, as stored. */
export const INSTANCE_SETTINGS = {
  partnerCommissionPoolPct: "10",
  partnerTermsNote: "as long as the partner agreement is in force",
  expectedCommissionPct: "10",
} as const;

export interface TemplateSeed {
  slug: string;
  name: string;
  language: "en";
  subject: string;
  bodyHtml: string;
}

const P = (text: string) => `<p style="margin:0 0 16px 0;">${text}</p>`;
const SIGN = P("Best regards,<br/>{{senderName}}");

export const INSTANCE_TEMPLATES: TemplateSeed[] = [
  // The prepared message on a rebook task (play 19). A discovery was booked and
  // then declined, cancelled, or simply left no record; a person presses Send.
  {
    slug: "discovery-rebook", name: "Rebook the discovery", language: "en",
    subject: "Finding another time: {{brandName}}",
    bodyHtml:
      P("Hi {{firstName}},") +
      P("We had a call in the diary and it looks like it did not go ahead. Entirely fine, these things move.") +
      P("Would another time suit you better? Send me a couple of windows that work in your week and I will put something in.") +
      SIGN,
  },
  // Acknowledgment: sent the moment a website lead lands.
  {
    slug: "website-ack", name: "Website acknowledgment", language: "en",
    subject: "We received your message: {{brandName}}",
    bodyHtml:
      P("Hi {{firstName}},") +
      P("Thanks for contacting {{brandName}}. We have your message and will reply within one business day.") +
      SIGN,
  },
  // The three steps of the website lead follow-up sequence.
  {
    slug: "followup-1", name: "Follow-up 1", language: "en",
    subject: "Following up on your request",
    bodyHtml:
      P("Hi {{firstName}},") +
      P("I am following up on the request from {{companyName}}. Would a short call this week suit you?") +
      SIGN,
  },
  {
    slug: "followup-2", name: "Follow-up 2", language: "en",
    subject: "Next steps for {{companyName}}",
    bodyHtml:
      P("Hi {{firstName}},") +
      P("If it helps, reply with a time that works for you and I will send an invitation.") +
      SIGN,
  },
  {
    slug: "followup-3", name: "Follow-up 3 (last)", language: "en",
    subject: "Closing the loop",
    bodyHtml:
      P("Hi {{firstName}},") +
      P("This is my last note on your request. If you would like to pick it up later, reply to this email.") +
      SIGN,
  },
];
