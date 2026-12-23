import { z } from "zod/v3";
import { WEBHOOK_EVENTS } from "@/lib/webhooks/service";

/**
 * What /api/v1/webhooks accepts (spec §8).
 */

export const createWebhookBodySchema = z
  .object({
    url: z.string().min(1),
    events: z.array(z.enum(WEBHOOK_EVENTS)).min(1),
  })
  .strict();
