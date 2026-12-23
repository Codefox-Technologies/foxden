import { z } from "zod/v3";

export const patchTemplateBodySchema = z
  .object({
    title: z.string().min(1).optional(),
    emailSubject: z.string().nullable().optional(),
    emailMessage: z.string().nullable().optional(),
    otpRequired: z.boolean().optional(),
    testMode: z.boolean().optional(),
  })
  .strict();
