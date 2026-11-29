import { z } from "zod/v3";

/**
 * PATCH /api/v1/templates/{id} body — template metadata edits (spec §4:
 * templates can be edited freely; structure changes go through the
 * recipients/fields routes). strict(): unknown keys are a loud 422.
 */
export const patchTemplateBodySchema = z
  .object({
    title: z.string().min(1).optional(),
    emailSubject: z.string().nullable().optional(),
    emailMessage: z.string().nullable().optional(),
    otpRequired: z.boolean().optional(),
    testMode: z.boolean().optional(),
  })
  .strict();
