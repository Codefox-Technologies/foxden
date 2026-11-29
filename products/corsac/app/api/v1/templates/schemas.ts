import { z } from "zod/v3";
import { apiDocumentSchema } from "@/app/api/v1/documents/schemas";

/**
 * Zod schemas for /api/v1/templates (spec §8). Template responses ARE the
 * document shape — same tables, `kind: 'template'`, roleName riding on
 * recipients. Zod-only imports: the OpenAPI registry consumes these.
 */

/** Multipart text fields on POST /templates; the PDF arrives as the `file` part. */
export const createTemplateFieldsSchema = z
  .object({
    title: z.string().min(1),
    test_mode: z.enum(["true", "false"]).optional(),
  })
  .strict();

export const listTemplatesResponseSchema = z.object({
  data: z.array(apiDocumentSchema),
  nextCursor: z.string().nullable(),
});
