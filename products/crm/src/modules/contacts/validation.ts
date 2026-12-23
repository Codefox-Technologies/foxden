import { z } from "zod/v3";
import { normalizeEmail } from "@/common/normalize";

/** Exported so `update_contact` over MCP applies the same rule. */
export const updatableEmail = z
  .string()
  .max(200)
  .refine((v) => v === "" || normalizeEmail(v) !== null, "Enter a valid email address");

// A key of the instance's language list (migration 0205), which the service checks.
const languageSchema = z.string().trim().min(1).max(40);
const sourceSchema = z.enum([
  "website",
  "outbound",
  "referral",
  "import",
  "manual",
]);

/** A blank one is left out. */
export const optionalText = (max: number) =>
  z.string().max(max).optional().or(z.literal("")).transform((v) => v || undefined);

export const contactInputSchema = z.object({
  firstName: z.string().min(1).max(120),
  lastName: z.string().max(120).default(""),
  email: z.string().email().optional().or(z.literal("")).transform((v) => v || undefined),
  phone: optionalText(40),
  hqPhone: optionalText(40),
  directPhone: optionalText(40),
  jobTitle: optionalText(120),
  linkedinUrl: optionalText(300),
  companyName: optionalText(200),
  // Any option this instance has configured, not the compiled-in ones: see leads/constants.ts.
  leadSource: z.string().max(40).optional().or(z.literal("")).transform((v) => v || undefined),
  vertical: optionalText(120),
  companySize: z.string().max(40).optional().or(z.literal("")).transform((v) => v || undefined),
  location: optionalText(200), // Free-text region (e.g. "Dubai, UAE")
  preferredLanguage: languageSchema.default("en"),
  source: sourceSchema.default("manual"),
  sourceDetail: z.string().max(400).optional(),
  notes: z.string().max(10_000).optional(),
  doNotCall: z.boolean().optional(), // Hard "never call" flag.
});

export type ContactInput = z.infer<typeof contactInputSchema>;

/**
 * The two selects can also arrive as `""`, the form's blank option, meaning clear (`updateContact` maps it
 * to NULL), or as the free text an import stored.
 */
export type ContactPatch = Omit<Partial<ContactInput>, "leadSource" | "companySize"> & {
  leadSource?: string;
  companySize?: string;
};

/** Present fields only. Shared by the Contacts and the Lead edit so both parse identically. */
export function contactPatchFromForm(formData: FormData) {
  const str = (k: string) => (formData.get(k) !== null ? String(formData.get(k)) : undefined);
  return {
    firstName: String(formData.get("firstName") ?? "") || undefined,
    lastName: str("lastName"),
    email: str("email"),
    phone: str("phone"),
    hqPhone: str("hqPhone"),
    directPhone: str("directPhone"),
    jobTitle: str("jobTitle"),
    linkedinUrl: str("linkedinUrl"),
    // The blank option is how the form says "clear this", so "" has to survive to the patch.
    leadSource: str("leadSource"),
    vertical: str("vertical"),
    companySize: str("companySize"),
    location: str("location"),
    companyName: str("companyName"),
    notes: str("notes"),
  };
}

/** Every field optional and no empty-to-undefined transform, so a field can still be cleared. */
export const contactUpdateSchema = z.object({
  firstName: z.string().max(120).optional(),
  lastName: z.string().max(120).optional(),
  // Gated on `normalizeEmail`, not on zod's `.email()`: an address it returns null for drops the row out of
  // the dedup index and the mail sync. `.email()` is stricter, and would make rows an import or Lusha
  // already stored unsaveable. `""` is the form clearing the field.
  email: updatableEmail.optional(),
  phone: z.string().max(40).optional(),
  hqPhone: z.string().max(40).optional(),
  directPhone: z.string().max(40).optional(),
  jobTitle: z.string().max(120).optional(),
  linkedinUrl: z.string().max(300).optional(),
  companyName: z.string().max(200).optional(),
  // `""` means clear. Length only, never an enum: the edit modal posts back whatever the record holds, and
  // refusing an old import's value would make the lead unsaveable. The service checks the lead source
  // against the workspace's list. Caps match `update_lead`.
  leadSource: z.string().max(120).optional(),
  vertical: z.string().max(120).optional(),
  companySize: z.string().max(60).optional(),
  location: z.string().max(200).optional(),
  preferredLanguage: languageSchema.optional(),
  notes: z.string().max(10_000).optional(),
  doNotCall: z.boolean().optional(),
});
