import { z } from "zod/v3";

/**
 * `storedName` is always a generated on-disk name, never anything the client sent. An omitted `currency`
 * inherits the opportunity's.
 */
export const proposalInputSchema = z.object({
  dealId: z.string().min(1),
  name: z.string().min(1).max(300),
  proposalDate: z
    .string()
    .date()
    .optional()
    .or(z.literal(""))
    .transform((v) => v || undefined),
  status: z.string().max(60).optional(),
  value: z.string().max(30).optional(),
  currency: z.string().max(3).optional(),
  notes: z.string().max(5000).optional(),
  fileName: z.string().max(300).optional(),
  storedName: z.string().max(120).optional(),
  contentType: z.string().max(200).optional(),
  sizeBytes: z.number().int().nonnegative().optional(),
});

export type ProposalInput = z.infer<typeof proposalInputSchema>;

/**
 * Percentages are strings, not numbers: the totals maths reads them as fixed-point decimals, and floats
 * would drift.
 */
const percent = z
  .string()
  .trim()
  .regex(/^\d{1,3}(\.\d{1,2})?$/, "A discount is a percentage, like 12.5")
  .refine((v) => Number(v) <= 100, "A discount cannot be more than 100%");

const quantity = z
  .string()
  .trim()
  .regex(/^\d{1,9}(\.\d{1,3})?$/, "A quantity is a number, like 2 or 2.5");

export const quoteInputSchema = z.object({
  name: z.string().trim().max(300).optional(),
  quoteDate: z.string().date().optional().or(z.literal("")).transform((v) => v || undefined),
  status: z.string().trim().max(60).optional(),
  notes: z.string().max(5000).optional(),
  priceListId: z.string().trim().min(1).optional(),
  discountPct: percent.optional(),
  taxPct: percent.optional(),
});

export type QuoteInput = z.infer<typeof quoteInputSchema>;

export const quoteUpdateSchema = z.object({
  name: z.string().trim().max(300).optional(),
  quoteDate: z.string().date().optional().or(z.literal("")),
  status: z.string().trim().max(60).optional(),
  notes: z.string().max(5000).optional(),
  discountPct: percent.optional(),
  taxPct: percent.optional(),
});

export type QuoteUpdate = z.infer<typeof quoteUpdateSchema>;

export const quoteLineInputSchema = z.object({
  productId: z.string().trim().min(1).optional(),
  description: z.string().trim().max(500).optional(),
  unit: z.string().trim().max(40).optional(),
  quantity: quantity.optional(),
  unitPrice: z.string().trim().max(30).optional(),
  discountPct: percent.optional(),
  /** Blank is the quote's rate. */
  taxPct: percent.optional().or(z.literal("")),
  position: z.number().int().min(0).optional(),
});

export type QuoteLineInput = z.infer<typeof quoteLineInputSchema>;

export const quoteLineUpdateSchema = z.object({
  description: z.string().trim().max(500).optional(),
  unit: z.string().trim().max(40).optional(),
  quantity: quantity.optional(),
  unitPrice: z.string().trim().max(30).optional(),
  discountPct: percent.optional(),
  /** Blank is the quote's rate. */
  taxPct: percent.optional().or(z.literal("")),
  position: z.number().int().min(0).optional(),
});

export type QuoteLineUpdate = z.infer<typeof quoteLineUpdateSchema>;

/**
 * What the pickers offer. The column is free text, because uploaded proposals carry whatever was typed and
 * must keep it.
 */
export const QUOTE_STATUSES = ["draft", "sent", "accepted", "rejected"] as const;
