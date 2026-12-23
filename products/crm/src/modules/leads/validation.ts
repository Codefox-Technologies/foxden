import { z } from "zod/v3";
import { optionalText, type ContactPatch } from "../contacts/validation";

/**
 * Needs a name and one way to reach them: an email, a mobile, the company's switchboard, or the company
 * itself.
 */
export const newLeadSchema = z
  .object({
    name: z.string().min(1).max(200),
    email: z.string().email().max(200).optional().or(z.literal("")).transform((v) => v || undefined),
    phone: optionalText(40), // primary / mobile line — drives dedup + call attribution
    hqPhone: optionalText(40),
    directPhone: optionalText(40),
    jobTitle: optionalText(120),
    linkedinUrl: optionalText(300),
    company: optionalText(200),
    // Any option this instance has configured, not the ones compiled in; see leads/constants.ts.
    leadSource: z.string().max(40).optional().or(z.literal("")).transform((v) => v || undefined),
    vertical: optionalText(120),
    companySize: z.string().max(40).optional().or(z.literal("")).transform((v) => v || undefined),
    location: optionalText(200), // free-text region (country/area)
    message: optionalText(5000),
    source: z.enum(["manual", "referral", "website", "outbound"]).default("manual"),
  })
  // Dedup identity is still the email or the mobile only, but a switchboard, or the company on its own, is
  // enough to work the lead.
  .refine((v) => Boolean(v.email || v.phone || v.hqPhone || v.company), { message: "need_email_or_phone" });

export const disqualifyLeadSchema = z.object({
  leadId: z.string().min(1),
  // No length cap here: disqualifyLead clamps to 2000, and a cap in the schema would turn a long reason into
  // a silent no-op.
  reason: z.string().optional().or(z.literal("")).transform((v) => v || undefined),
  // disqualifyLead checks it is offered.
  reasonCode: z.string().max(40).optional().or(z.literal("")).transform((v) => v || undefined),
});

/**
 * The lead page shows `location`, `company_id` and the qualification columns from the lead's own row, but
 * its Edit modal posts a contact patch, so those must move across or the save changes nothing on screen.
 * The contact keeps its own copies: a person can be a lead at one company and a contact at another.
 * `companyName` comes out separately because turning it into an id needs the caller's transaction.
 */
export function splitLeadContactPatch(patch: ContactPatch): {
  contactPatch: ContactPatch;
  leadPatch: Pick<ContactPatch, "leadSource" | "vertical" | "companySize" | "location">;
  companyName: string | undefined;
} {
  const { leadSource, vertical, companySize, location, companyName, ...contactPatch } = patch;
  return {
    contactPatch,
    leadPatch: { leadSource, vertical, companySize, location },
    companyName,
  };
}
