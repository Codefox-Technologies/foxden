import { z } from "zod/v3";
import { FIELD_TYPES } from "@/lib/documents/field-types";

/**
 * POST /api/v1/documents/{id}/fields body — types only; geometry stays in
 * the service (InvalidFieldError → 422) so builder and API enforce one rule.
 * strict(): unknown keys are a loud 422 (pinned /api/v1 convention).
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
    // 1 to 50 unique strings of 1 to 100 chars: the service enforces the
    // rules and the choice-types-only constraint (InvalidFieldError, 422).
    options: z.array(z.string()).optional(),
  })
  .strict();
