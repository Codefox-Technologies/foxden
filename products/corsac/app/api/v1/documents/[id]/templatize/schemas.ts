import { z } from "zod/v3";

/**
 * POST /api/v1/documents/{id}/templatize body — optional title for the new
 * template (source title inherited otherwise). strict(): unknown keys are
 * a loud 422.
 */
export const templatizeBodySchema = z
  .object({
    title: z.string().min(1).optional(),
  })
  .strict();
