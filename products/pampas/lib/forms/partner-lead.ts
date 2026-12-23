import type { FennecLeadField } from "@/lib/destinations/fennec-fields";

/**
 * The partner referral form a Fennec portal embeds. Four things silently break it when wrong:
 * - `submission_token` is a hidden field. Fennec puts it in the frame's URL; without the hidden field every referral
 *   arrives uncredited.
 * - every field maps to its own lead field, not a `Label: value` line inside the message.
 * - the thank-you screen never redirects: a redirect into the portal shows an error whenever Fennec is down, though
 *   the referral was kept.
 * - it is an open form with no invitation gate. An emailed code would prove the partner's address, and the Fennec
 *   destination prefers a proven address, so every referral would carry the partner's inbox instead of the lead's.
 */

export const PARTNER_LEAD_FORM_KEY = "partner-lead";
export const PARTNER_LEAD_FORM_NAME = "Partner referral";

/** Where a partner's own referrals list lives on a Fennec instance. */
const PORTAL_REFERRALS_PATH = "/portal/referrals";

/** Lead field → form field key. Every key here must be a field below. */
export const PARTNER_LEAD_MAPPING: Partial<Record<FennecLeadField, string>> = {
  firstName: "first_name",
  lastName: "last_name",
  jobTitle: "job_title",
  company: "company",
  phone: "mobile",
  email: "email",
  hqPhone: "office_phone",
  message: "conversation",
};

/** Nothing but the origin: a path would never match a browser's frame check. */
export function portalOrigin(raw: string, paired: string | null = null): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(`"${raw}" is not a URL. Pass the portal's origin, e.g. https://crm.codefox.ai`);
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && (local || url.origin === paired))) {
    throw new Error(`"${raw}" must be https: a browser will not frame the form under anything else`);
  }
  return url.origin;
}

interface FieldSpec {
  id: string;
  key: string;
  type: string;
  label: string;
  pageId: string;
  required?: boolean;
  hint?: string;
  autocomplete?: string;
  validation?: { maxLength?: number };
}

const field = (
  id: string,
  type: string,
  label: string,
  pageId: string,
  extra: Omit<FieldSpec, "id" | "key" | "type" | "label" | "pageId"> = {},
): FieldSpec => ({ id, key: id, type, label, pageId, ...extra });

/** The definition, its thank-you screen linking to this portal. */
export function partnerLeadDefinition(origin: string) {
  return {
    schemaVersion: 1,
    pages: [{ id: "who", title: "Who are you introducing?" }],
    fields: [
      field("first_name", "short_text", "First name", "who", { required: true, autocomplete: "off", validation: { maxLength: 120 } }),
      field("last_name", "short_text", "Surname", "who", { required: true, autocomplete: "off", validation: { maxLength: 120 } }),
      field("job_title", "short_text", "Job title", "who", { required: true, validation: { maxLength: 120 } }),
      field("company", "short_text", "Company", "who", { required: true, validation: { maxLength: 200 } }),
      field("mobile", "phone", "Mobile number", "who", { required: true, hint: "The number we will call them on." }),
      field("email", "email", "Email", "who", { required: true, autocomplete: "off" }),
      field("office_phone", "phone", "Office number", "who"),
      // Optional like the rest of what is not contact detail: a partner who has
      // nothing to add still sends the referral. It becomes the lead's message.
      field("conversation", "long_text", "What conversation did you have with them?", "who", { validation: { maxLength: 3000 } }),
    ],
    logic: [],
    variables: [],
    hiddenFields: ["submission_token"],
    screens: {
      thankYou: {
        title: "Thank you",
        message: `Your referral has been sent. You can follow it on your referrals list: ${origin}${PORTAL_REFERRALS_PATH}`,
      },
    },
    layout: "classic",
    theme: { density: "regular" },
    settings: { locale: "en" },
  };
}
