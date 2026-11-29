import { z } from "zod/v3";
import { instantiateBodySchema } from "../documents/schemas";

/**
 * POST /api/v1/templates/{id}/bulk-send body: up to 500 rows, each exactly a
 * create-from-template body (every placeholder role bound once, optional
 * prefill keyed by the TEMPLATE's field ids), so a row means the same thing
 * here as it does to POST /templates/{id}/documents. strict() throughout.
 */
export const bulkSendBodySchema = z
  .object({
    rows: z.array(instantiateBodySchema).min(1).max(500),
  })
  .strict();

/** A batch's progress. `sent` and `completed` count documents; `pending` is rows still queued. */
export const bulkBatchSchema = z.object({
  id: z.string(),
  templateId: z.string(),
  title: z.string(),
  createdAt: z.string(),
  total: z.number().int(),
  sent: z.number().int(),
  completed: z.number().int(),
  failed: z.number().int(),
  pending: z.number().int(),
  failures: z.array(z.object({ row: z.number().int(), error: z.string() })),
});
