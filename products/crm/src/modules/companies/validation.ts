import { z } from "zod/v3";

/** Patch validation for the company detail edit card. Every field optional so a
 * partial post still applies; caps guard the text columns. The FK fields
 * (account owner / primary contact / decision-maker) accept an id or "" — the
 * service reads "" as "clear to null". companySize is enum-checked; a blank
 * selection is sent as undefined (leave unchanged), matching the contacts form. */
export const companyUpdateSchema = z.object({
  // Reachable from the inline editor now that the name is editable: clearing
  // the box must say why, not print zod's default "at least 1 character(s)".
  name: z.string().min(1, "A company needs a name").max(200).optional(),
  website: z.string().max(500).optional(),
  phone: z.string().max(40).optional(),
  notes: z.string().max(10_000).optional(),
  linkedinUrl: z.string().max(300).optional(),
  vertical: z.string().max(120).optional(),
  // Any option this instance has configured (settings `lead_sources` /
  // `company_sizes`), not the six and five compiled in — see leads/constants.ts.
  companySize: z.string().max(40).optional(),
  // Bastian (go-live): free-text region the company is based in (Europe, UK, USA…).
  location: z.string().max(120).optional(),
  accountOwnerId: z.string().max(64).optional(),
  primaryContactId: z.string().max(64).optional(),
  decisionMakerId: z.string().max(64).optional(),
});

export type CompanyUpdate = z.infer<typeof companyUpdateSchema>;

/** A new site on a company. `name` is what the branch is called ("Cape Town"),
 * `address` the street address it is known by, `location` the same free-text
 * region every other entity carries — same 120 cap as the company's own. */
export const siteInputSchema = z.object({
  name: z.string().trim().min(1, "A site needs a name").max(200),
  address: z.string().max(500).optional(),
  location: z.string().max(120).optional(),
});

export type SiteInput = z.infer<typeof siteInputSchema>;

/** Patch for the site inline editor — every field optional, same caps. */
export const siteUpdateSchema = siteInputSchema.partial();

export type SiteUpdate = z.infer<typeof siteUpdateSchema>;
