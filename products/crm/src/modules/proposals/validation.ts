import { z } from "zod/v3";

/**
 * Bastian's Proposals (#10). Text fields come from the upload form; the file
 * metadata (fileName/storedName/contentType/sizeBytes) is derived by the route
 * AFTER it has safely written the bytes — `storedName` is always a generated
 * on-disk name, never anything the client sent. Length caps guard the text
 * columns; `value` is a user-entered amount parsed to centimes in the service.
 * `currency` is optional — when omitted it inherits the Opportunity's currency;
 * when given it has to be one the instance bills in (settings registry).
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
 * Quotes. A quote is a proposal with lines, so these sit beside the proposal
 * schemas rather than in a module of their own.
 *
 * Percentages are strings, not numbers: they land in `numeric(5,2)` columns and
 * the totals maths reads them as fixed-point decimals. Turning them into floats
 * on the way through is exactly the drift that maths exists to avoid.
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
  /** A typed amount, same shape the rest of the app takes money in. */
  unitPrice: z.string().trim().max(30).optional(),
  discountPct: percent.optional(),
  /** This line's own tax rate (DEAL-13); blank is the quote's rate. */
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
  /** This line's own tax rate (DEAL-13); blank is the quote's rate. */
  taxPct: percent.optional().or(z.literal("")),
  position: z.number().int().min(0).optional(),
});

export type QuoteLineUpdate = z.infer<typeof quoteLineUpdateSchema>;

/**
 * The four statuses a quote moves through. Free text in the column — the
 * existing uploaded proposals carry whatever was typed and must keep it — but
 * these are what the pickers offer, in one place rather than one per form.
 */
export const QUOTE_STATUSES = ["draft", "sent", "accepted", "rejected"] as const;
