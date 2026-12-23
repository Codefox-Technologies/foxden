import { z } from "zod/v3";
import { FORM_KEY } from "@/lib/forms/keys";

/**
 * Wire schemas for /api/v1/forms (plan 9 Task 4). Corsac's convention:
 * snake_case query/body params, camelCase response bodies.
 *
 * `definition` is `z.unknown()` at the wire on purpose: `importDefinition` /
 * `updateWorkingDefinition` are the validators — the API never duplicates
 * definition validation.
 */

export const createFormBodySchema = z
  .object({
    name: z.string().min(1),
    key: z.string().regex(FORM_KEY).optional(),
    test_mode: z.boolean().optional(),
    definition: z.unknown().optional(),
  })
  .strict();

export const updateDefinitionBodySchema = z
  .object({
    definition: z.unknown(),
    revision: z.number().int().min(1).max(2_147_483_647),
  })
  .strict();

/** §10 bounds live in publishForm's validateRetention — shape only at the wire. */
const retentionChoiceSchema = z
  .object({
    responseDays: z.number().nullable(),
    fileDays: z.number().nullable().optional(),
  })
  .strict();

export const publishFormBodySchema = z
  .object({
    retention: retentionChoiceSchema.optional(),
    revision: z.number().int().optional(),
  })
  .strict();
