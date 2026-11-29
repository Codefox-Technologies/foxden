import { z } from "zod/v3";

/** Optional POST /api/v1/documents/{id}/void body. strict(): request bodies
 * reject unknown keys loudly — the pinned /api/v1 convention. */
export const voidDocumentBodySchema = z
  .object({
    reason: z.string().optional(),
  })
  .strict();
