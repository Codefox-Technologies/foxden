import { z } from "zod/v3";

export const voidDocumentBodySchema = z
  .object({
    reason: z.string().optional(),
  })
  .strict();
