import { z } from "zod/v3";
import { optionalText } from "@/modules/contacts/validation";

/**
 * Shape only: the kinds are an option list, and the services refuse one that is not on it. A kind whose
 * role is `earns` earns a referral commission.
 */
export const partnerKindSchema = z.string().trim().regex(/^[a-z0-9][a-z0-9_]{0,39}$/, "not_a_partner_kind");

const commissionPct = z
  .string()
  .optional()
  .or(z.literal(""))
  .transform((v) => (v && v.trim() ? v.trim() : undefined))
  .refine(
    (v) => v === undefined || (!Number.isNaN(Number(v)) && Number(v) >= 0 && Number(v) <= 100),
    { message: "commission_out_of_range" },
  );

export const partnerUpdateSchema = z.object({
  // Absent or blank leaves the name as it is: a partner always has one.
  name: z.string().trim().max(200).optional().transform((v) => v || undefined),
  status: z.enum(["pending", "active", "ended"]).optional(),
  kind: partnerKindSchema.optional(),
  partnershipNature: optionalText(5000),
  commissionPct,
  // A share, or a fixed amount per won deal (typed, such as "1 500") in a currency.
  commissionKind: z.enum(["share", "fixed"]).optional(),
  commissionFixedAmount: optionalText(30),
  commissionFixedCurrency: optionalText(3),
  agreementSigned: z.coerce.boolean().optional(),
  agreementSignedAt: optionalText(20),
  agreementUrl: optionalText(500),
  agreementNotes: optionalText(2000),
  location: optionalText(200),
  // Kept as a raw "YYYY-MM-DD" string, like `agreementSignedAt`.
  startDate: optionalText(20),
  paymentReference: optionalText(200),
  paymentNotes: optionalText(2000),
  notes: optionalText(5000),
});
