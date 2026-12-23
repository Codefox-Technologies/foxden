import { z } from "zod/v3";
import { instantiateBodySchema } from "../documents/schemas";

/**
 * Up to 500 rows, each exactly a POST /templates/{id}/documents body: prefill is keyed by the template's field
 * ids.
 */
export const bulkSendBodySchema = z
  .object({
    rows: z.array(instantiateBodySchema).min(1).max(500),
  })
  .strict();
