import { z } from "zod/v3";
import type { ContactPatch } from "../contacts/validation";

/** Manual lead entry (rep logs a phone-in / referral). Needs a name and at
 * least an email, a mobile, or the company's switchboard (a switchboard-only
 * lead is a verified company whose person is not known yet; the name is the
 * decider's title). */
const optionalText = (max: number) =>
  z.string().max(max).optional().or(z.literal("")).transform((v) => v || undefined);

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
    // Any option this instance has configured (settings `lead_sources` /
    // `company_sizes`), not the six and five compiled in — see leads/constants.ts.
    leadSource: z.string().max(40).optional().or(z.literal("")).transform((v) => v || undefined),
    vertical: optionalText(120),
    companySize: z.string().max(40).optional().or(z.literal("")).transform((v) => v || undefined),
    location: optionalText(200), // free-text region (country/area)
    message: optionalText(5000),
    source: z.enum(["manual", "referral", "website", "outbound"]).default("manual"),
  })
  // Dedup identity is still email or the mobile line only (HQ is a shared
  // switchboard), but a switchboard alone is enough to work the lead.
  .refine((v) => Boolean(v.email || v.phone || v.hqPhone), { message: "need_email_or_phone" });

export const disqualifyLeadSchema = z.object({
  leadId: z.string().min(1),
  // No length cap here — disqualifyLead clamps to 2000 chars; capping in the
  // schema only turned a long reason into a silent no-op (void action, no error UI).
  reason: z.string().optional().or(z.literal("")).transform((v) => v || undefined),
  // A key of the instance's disqualify reasons (option_list_items); disqualifyLead checks it is offered.
  reasonCode: z.string().max(40).optional().or(z.literal("")).transform((v) => v || undefined),
});

/**
 * Split one Edit-modal patch into the part that belongs to the contact and the
 * part that belongs to the lead.
 *
 * The lead detail page renders `leads.location`, `leads.company_id` and the
 * three qualification columns from the LEAD's own row, but the modal behind its
 * Edit button posts a *contact* patch. Whatever is not moved across here is
 * written to a record the page does not read, so the save lands and the page
 * never moves — which is indistinguishable, from the outside, from a save that
 * did nothing. Bastian reported exactly that.
 *
 * The contact keeps its own copies. Mirroring the lead's values onto them would
 * silently clobber a person who is a lead at one company and a contact at
 * another, which is the whole reason the columns are allowed to diverge.
 *
 * `companyName` comes out separately because turning it into an id needs a
 * transaction, which is the caller's to hold.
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
