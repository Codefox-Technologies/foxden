import { z } from "zod/v3";

export const dealInputSchema = z.object({
  title: z.string().min(1).max(300),
  pipelineId: z.string().min(1),
  stageId: z.string().min(1).optional(),
  contactId: z.string().min(1),
  companyId: z.string().optional(),
  ownerId: z.string().optional(),
  /** User-entered amount like "12 500.50"; empty = no value yet. */
  value: z.string().max(30).optional(),
  /** Shape only — `createDeal` resolves it against the instance's configured
   * currencies (settings registry). Omitted means "the instance's default". */
  currency: z.string().max(3).optional(),
  expectedClose: z.string().date().optional().or(z.literal("")).transform((v) => v || undefined),
  /** Bastian (go-live): free-text region, e.g. "Europe", "UK", "USA". */
  location: z.string().max(120).optional(),
});

export type DealInput = z.infer<typeof dealInputSchema>;

/** Patch validation for the deal edit path — length caps mirror create,
 * every field optional; ownerId/expectedClose nullable so they can be
 * cleared. Guards against unbounded title/value into text columns. */
export const dealUpdateSchema = z.object({
  title: z.string().max(300).optional(),
  value: z.string().max(30).optional(),
  currency: z.string().max(3).optional(),
  ownerId: z.string().max(64).nullable().optional(),
  expectedClose: z.string().max(30).nullable().optional(),
  location: z.string().max(120).nullable().optional(),
  companyId: z.string().max(64).nullable().optional(),
  agreedStartAt: z.string().datetime().nullable().optional(),
});

export const moveDealSchema = z.object({
  dealId: z.string().min(1),
  toStageId: z.string().min(1),
  lostReason: z.string().max(500).optional(),
  earlierMoveWasMistake: z.boolean().optional(),
});

/** Bastian's Win-Back Hub (#4): qualitative loss capture on a closed-lost
 * opportunity. Every field optional and nullable so each can be cleared; the
 * suggested win-back date is an ISO date string (or null). Length caps guard
 * unbounded free-text into these columns, mirroring the other deal edit paths. */
export const winbackUpdateSchema = z.object({
  lostReason: z.string().max(500).nullable().optional(),
  detailedExplanation: z.string().max(5000).nullable().optional(),
  objections: z.string().max(5000).nullable().optional(),
  competitor: z.string().max(300).nullable().optional(),
  previousProposal: z.string().max(5000).nullable().optional(),
  whatWouldChange: z.string().max(5000).nullable().optional(),
  suggestedWinbackDate: z.string().date().nullable().optional(),
});

export type WinbackUpdate = z.infer<typeof winbackUpdateSchema>;
