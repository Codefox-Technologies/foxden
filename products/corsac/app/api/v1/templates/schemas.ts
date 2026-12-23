import { z } from "zod/v3";

/** Multipart text fields on POST /api/v1/templates (spec §8); the PDF arrives as the `file` part. */
export const createTemplateFieldsSchema = z
  .object({
    title: z.string().min(1),
    test_mode: z.enum(["true", "false"]).optional(),
  })
  .strict();
