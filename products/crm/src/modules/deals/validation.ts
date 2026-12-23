import { z } from "zod/v3";

export const dealInputSchema = z.object({
  title: z.string().min(1).max(300),
  pipelineId: z.string().min(1),
  stageId: z.string().min(1).optional(),
  contactId: z.string().min(1),
  companyId: z.string().optional(),
  ownerId: z.string().optional(),
  /** A typed amount like "12 500.50"; empty = no value yet. */
  value: z.string().max(30).optional(),
  /**
   * Shape only: `createDeal` resolves it against the instance's currencies. Omitted means the instance's
   * default.
   */
  currency: z.string().max(3).optional(),
  expectedClose: z.string().date().optional().or(z.literal("")).transform((v) => v || undefined),
  /** Free-text region, such as "Europe", "UK", "USA". */
  location: z.string().max(120).optional(),
});

export type DealInput = z.infer<typeof dealInputSchema>;

/** Every field optional; ownerId and expectedClose are nullable so they can be cleared. */
export const dealUpdateSchema = z.object({
  title: z.string().max(300).optional(),
  value: z.string().max(30).optional(),
  currency: z.string().max(3).optional(),
  ownerId: z.string().max(64).nullable().optional(),
  expectedClose: z.string().max(30).nullable().optional(),
  location: z.string().max(120).nullable().optional(),
  companyId: z.string().max(64).nullable().optional(),
  agreedStartAt: z.string().datetime().nullable().optional(),
  renewsOn: z.string().date().nullable().optional(),
});

export const moveDealSchema = z.object({
  dealId: z.string().min(1),
  toStageId: z.string().min(1),
  lostReason: z.string().max(500).optional(),
  earlierMoveWasMistake: z.boolean().optional(),
});

/**
 * Every field optional and nullable so each can be cleared; the win-back date is an ISO date string (or
 * null).
 */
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
