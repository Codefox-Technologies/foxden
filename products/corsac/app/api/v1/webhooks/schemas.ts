import { z } from "zod/v3";
import { WEBHOOK_EVENTS } from "@/lib/webhooks/service";

/**
 * Zod schemas for /api/v1/webhooks (spec §8). Zod-only imports: the
 * OpenAPI registry consumes these. The signing secret appears ONLY in the
 * create/rotate response schemas — the Webhook shape itself never has one.
 */

export const createWebhookBodySchema = z
  .object({
    url: z.string().min(1),
    events: z.array(z.enum(WEBHOOK_EVENTS)).min(1),
  })
  .strict();

export const webhookSchema = z.object({
  id: z.string(),
  url: z.string(),
  events: z.array(z.enum(WEBHOOK_EVENTS)),
  enabled: z.boolean(),
  createdAt: z.string(),
});

/** POST /webhooks response: the webhook plus its one-time plaintext secret. */
export const createdWebhookSchema = webhookSchema.extend({ secret: z.string() });

export const rotatedSecretSchema = z.object({ secret: z.string() });

export const listWebhooksResponseSchema = z.object({ data: z.array(webhookSchema) });

export const webhookDeliverySchema = z.object({
  id: z.string(),
  event: z.enum(WEBHOOK_EVENTS),
  attempt: z.number().int(),
  statusCode: z.number().int().nullable(),
  responseSnippet: z.string().nullable(),
  deliveredAt: z.string().nullable(),
  createdAt: z.string(),
});

export const listDeliveriesResponseSchema = z.object({
  data: z.array(webhookDeliverySchema),
  nextCursor: z.string().nullable(),
});
