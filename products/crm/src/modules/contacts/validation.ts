import { z } from "zod/v3";
import { normalizeEmail } from "@/common/normalize";

/**
 * The email rule for PATCHING a contact, exported so `update_contact` on the
 * MCP server applies the same one. Two writers with two rules is how an address
 * becomes editable in the browser and refused by an agent, on the same row.
 */
export const updatableEmail = z
  .string()
  .max(200)
  .refine((v) => v === "" || normalizeEmail(v) !== null, "Enter a valid email address");

// A key of the instance's language list (PLAT-15, migration 0205), which the
// service checks: ar, fr and en on every instance, plus any an admin adds.
const languageSchema = z.string().trim().min(1).max(40);
const sourceSchema = z.enum([
  "website",
  "outbound",
  "referral",
  "import",
  "manual",
]);

const optionalText = (max: number) =>
  z.string().max(max).optional().or(z.literal("")).transform((v) => v || undefined);

export const contactInputSchema = z.object({
  firstName: z.string().min(1).max(120),
  lastName: z.string().max(120).default(""),
  email: z.string().email().optional().or(z.literal("")).transform((v) => v || undefined),
  phone: optionalText(40), // primary / mobile line
  hqPhone: optionalText(40),
  directPhone: optionalText(40),
  jobTitle: optionalText(120),
  linkedinUrl: optionalText(300),
  companyName: optionalText(200),
  // Any option this instance has configured (settings `lead_sources` /
  // `company_sizes`), not the six and five compiled in — see leads/constants.ts.
  leadSource: z.string().max(40).optional().or(z.literal("")).transform((v) => v || undefined),
  vertical: optionalText(120),
  companySize: z.string().max(40).optional().or(z.literal("")).transform((v) => v || undefined),
  location: optionalText(200), // free-text region (e.g. "Dubai, UAE")
  preferredLanguage: languageSchema.default("en"),
  source: sourceSchema.default("manual"),
  sourceDetail: z.string().max(400).optional(),
  notes: z.string().max(10_000).optional(),
  doNotCall: z.boolean().optional(), // hard "never call" flag
});

export type ContactInput = z.infer<typeof contactInputSchema>;

/** What an *edit* may carry, which is not quite what a create carries: the two
 * selects can also arrive as `""`, the form's blank "—" option, meaning clear
 * (`updateContact` maps that to NULL), or as the free text an import stored on the
 * record. Every `Partial<ContactInput>` is still a valid patch, so the bulk/enrich
 * callers are unaffected. */
export type ContactPatch = Omit<Partial<ContactInput>, "leadSource" | "companySize"> & {
  leadSource?: string;
  companySize?: string;
};

/** Map an edit-form FormData to the `contactUpdateSchema` shape — present fields
 * only, enum selects send "" for "leave unchanged" → undefined. Shared by the
 * Contacts detail edit and the Lead detail edit so both parse identically. */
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
    // Enum selects: the blank "—" option is how the form says "clear this", so
    // "" has to survive to the patch. Sending undefined instead meant picking
    // "—" and saving silently kept the old value — the field just came back.
    leadSource: str("leadSource"),
    vertical: str("vertical"),
    companySize: str("companySize"),
    location: str("location"),
    companyName: str("companyName"),
    notes: str("notes"),
  };
}

/** Patch validation for the edit path — same length caps as create, but
 * every field optional and no empty→undefined transform, so a field can
 * still be cleared. Guards against unbounded strings into text columns. */
export const contactUpdateSchema = z.object({
  firstName: z.string().max(120).optional(),
  lastName: z.string().max(120).optional(),
  // Gated on `normalizeEmail`, not on zod's `.email()`, and the difference is
  // deliberate. The harm this closes is precise: an edit could save
  // "john.doe@acme", `normalizeEmail` returned null for it, and the row lost
  // its `normalized_email` — falling silently out of the unique-email dedup
  // index and out of the Gmail sync's contact set while the list still showed
  // the address. So the right predicate is the one that decides that:
  // `normalizeEmail(v) !== null`.
  //
  // `.email()` is STRICTER, and stricter is wrong here. The CSV import gates on
  // `normalizeEmail` alone (capture/csv.ts) and never parses this schema, and
  // the Lusha mapping writes vendor email with no gate at all — so addresses
  // like "a..b@acme.com" are already stored. Under `.email()` those rows become
  // unsaveable from the edit modal over a field the rep did not touch, which is
  // the same "an import made a record the app refuses to edit" bug being fixed
  // on another branch this week.
  //
  // Create keeps `.email()`: it is a form-only path with no legacy rows behind
  // it, so being stricter there costs nothing.
  // `""` stays allowed — that is the form clearing the field.
  email: updatableEmail.optional(),
  phone: z.string().max(40).optional(),
  hqPhone: z.string().max(40).optional(),
  directPhone: z.string().max(40).optional(),
  jobTitle: z.string().max(120).optional(),
  linkedinUrl: z.string().max(300).optional(),
  companyName: z.string().max(200).optional(),
  // `""` is the blank "—" option, and means clear — the service maps it to NULL.
  // Length only, never an enum: the edit modal posts back whatever the record
  // holds, and an old import's "ZoomInfo" or "SME (20–49)" refused here made
  // the lead unsaveable. The lead source is checked against the workspace's
  // list in the service (`resolveLeadSource`), which keeps the one the record
  // already has. Caps match `update_lead`, the other writer of these columns.
  leadSource: z.string().max(120).optional(),
  vertical: z.string().max(120).optional(),
  companySize: z.string().max(60).optional(),
  location: z.string().max(200).optional(),
  preferredLanguage: languageSchema.optional(),
  notes: z.string().max(10_000).optional(),
  doNotCall: z.boolean().optional(),
});
