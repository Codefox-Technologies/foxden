import { z } from "zod/v3";

/**
 * Every field is optional, so a partial post still applies. "" on an FK field means clear to null; a blank
 * companySize is sent as undefined (leave unchanged).
 */
export const companyUpdateSchema = z.object({
  // Clearing the box must say why, not print zod's default.
  name: z.string().min(1, "A company needs a name").max(200).optional(),
  website: z.string().max(500).optional(),
  phone: z.string().max(40).optional(),
  notes: z.string().max(10_000).optional(),
  linkedinUrl: z.string().max(300).optional(),
  vertical: z.string().max(120).optional(),
  // Any option this instance has configured, not the ones compiled in; see leads/constants.ts.
  companySize: z.string().max(40).optional(),
  // Free-text region the company is based in.
  location: z.string().max(120).optional(),
  accountOwnerId: z.string().max(64).optional(),
  primaryContactId: z.string().max(64).optional(),
  decisionMakerId: z.string().max(64).optional(),
});

export type CompanyUpdate = z.infer<typeof companyUpdateSchema>;

/**
 * `name` is what the branch is called, `address` its street address, `location` the same free-text region
 * the company has.
 */
export const siteInputSchema = z.object({
  name: z.string().trim().min(1, "A site needs a name").max(200),
  address: z.string().max(500).optional(),
  location: z.string().max(120).optional(),
});

export type SiteInput = z.infer<typeof siteInputSchema>;

const siteUpdateSchema = siteInputSchema.partial();

export type SiteUpdate = z.infer<typeof siteUpdateSchema>;
