import { z } from "zod/v3";
import { FIELD_TYPES } from "@/lib/documents/field-types";

/**
 * Types only: geometry stays in the service, so builder and API enforce one rule. strict(): an unknown key is
 * a 422, as in every /api/v1 body.
 */
export const addFieldBodySchema = z
  .object({
    recipientId: z.string(),
    type: z.enum(FIELD_TYPES),
    page: z.number().int(),
    x: z.number(),
    y: z.number(),
    w: z.number(),
    h: z.number(),
    required: z
      .boolean()
      .optional()
      .describe("The signer must fill it in. Default true, except a checkbox or a readOnly field."),
    readOnly: z.boolean().optional(),
    label: z.string().optional(),
    value: z.string().optional(),
    // The service enforces 1 to 50 unique strings of 1 to 100 chars, on choice types only.
    options: z.array(z.string()).optional(),
  })
  .strict();
