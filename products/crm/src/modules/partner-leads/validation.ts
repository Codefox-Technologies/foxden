import { z } from "zod/v3";
import { partnerKindSchema } from "@/modules/partners/validation";

/** Manual Potential-Partnership-Lead entry. Mirrors newLeadSchema: needs a name
 * and at least an email or phone so the contact can be deduped. `partnershipNature`
 * is the free-text "why they'd partner with us" captured at the lead stage. */
const optionalText = (max: number) =>
  z.string().max(max).optional().or(z.literal("")).transform((v) => v || undefined);

export const newPartnerLeadSchema = z
  .object({
    name: z.string().min(1).max(200),
    email: z.string().email().max(200).optional().or(z.literal("")).transform((v) => v || undefined),
    phone: optionalText(40), // primary / mobile line — drives dedup
    hqPhone: optionalText(40),
    directPhone: optionalText(40),
    jobTitle: optionalText(120),
    linkedinUrl: optionalText(300),
    company: optionalText(200),
    partnershipNature: optionalText(5000),
    // Absent is the column's default kind.
    kind: partnerKindSchema.optional(),
    location: optionalText(120),
    message: optionalText(5000),
    source: z.enum(["manual", "referral", "website", "outbound"]).default("manual"),
  })
  // Dedup identity is email or the mobile line only (HQ is a shared switchboard).
  .refine((v) => Boolean(v.email || v.phone), { message: "need_email_or_phone" });

export const disqualifyPartnerLeadSchema = z.object({
  partnerLeadId: z.string().min(1),
  reason: z.string().optional().or(z.literal("")).transform((v) => v || undefined),
});

/** Convert a partner lead into a Partner — the terms Bastian asked for. */
export const convertPartnerLeadSchema = z.object({
  partnerLeadId: z.string().min(1),
  name: z.string().min(1).max(200),
  kind: partnerKindSchema.optional(),
  partnershipNature: optionalText(5000),
  // Commission percentage kept as a validated numeric string (0–100) for the
  // numeric(5,2) column; "" → undefined.
  commissionPct: z
    .string()
    .optional()
    .or(z.literal(""))
    .transform((v) => (v && v.trim() ? v.trim() : undefined))
    .refine(
      (v) => v === undefined || (!Number.isNaN(Number(v)) && Number(v) >= 0 && Number(v) <= 100),
      { message: "commission_out_of_range" },
    ),
  // How they are paid from the start (K3): a share, or a fixed amount per won deal in a currency.
  commissionKind: z.enum(["share", "fixed"]).optional(),
  commissionFixedAmount: optionalText(30),
  commissionFixedCurrency: optionalText(3),
  agreementSigned: z.coerce.boolean().optional(),
  agreementSignedAt: optionalText(20),
  agreementUrl: optionalText(500),
  agreementNotes: optionalText(2000),
});
