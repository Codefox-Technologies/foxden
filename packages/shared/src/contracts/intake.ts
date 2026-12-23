/**
 * A receiver stores the parsed payload with its `v` and replay reads it back with the same schema, so a change
 * here is a new version, never an edit.
 * Signed as Standard Webhooks (https://www.standardwebhooks.com): `${webhook-id}.${webhook-timestamp}.${rawBody}`,
 * so the dedup key and the replay window are both covered.
 */

import { z } from "zod/v4";
import { svixSignature, verifySvixSignature } from "./svix.ts";

export const STANDARD_WEBHOOK_HEADERS = {
  id: "webhook-id",
  timestamp: "webhook-timestamp",
  signature: "webhook-signature",
} as const;
/** Mirrors `webhook-id`, for receivers that dedupe on the conventional header. */
export const IDEMPOTENCY_KEY_HEADER = "idempotency-key";
/** Headers for one signed delivery. `secret` is `whsec_<base64>`. */
export function signStandardWebhook(
  id: string,
  rawBody: string,
  secret: string,
  nowMs: number = Date.now(),
): Record<string, string> {
  const ts = String(Math.floor(nowMs / 1000));
  return {
    [STANDARD_WEBHOOK_HEADERS.id]: id,
    [STANDARD_WEBHOOK_HEADERS.timestamp]: ts,
    [STANDARD_WEBHOOK_HEADERS.signature]: `v1,${svixSignature(id, ts, rawBody, secret)}`,
    [IDEMPOTENCY_KEY_HEADER]: id,
  };
}

/** Verifies a Standard Webhooks delivery over the RAW body; false (never throws) on any failure. */
export function verifyStandardWebhook(
  get: (name: string) => string | null,
  rawBody: string,
  secret: string,
  nowMs: number = Date.now(),
): boolean {
  return verifySvixSignature(
    {
      id: get(STANDARD_WEBHOOK_HEADERS.id),
      timestamp: get(STANDARD_WEBHOOK_HEADERS.timestamp),
      signatures: get(STANDARD_WEBHOOK_HEADERS.signature),
    },
    rawBody,
    secret,
    nowMs,
  );
}

const ID = z.string().min(1).max(200);
const KEY = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
/** An automation's key: plain, or `tpl.<template>.<key>` when a template install owns it. */
const AUTOMATION_KEY = z.string().regex(/^(tpl\.[a-z][a-z0-9_]{0,30}\.)?[a-z][a-z0-9_]{0,62}$/);

/** A JSON object body. Receivers cap the raw size before parsing. */
const JsonObject = z.record(z.string(), z.unknown());

/** v1: a signed webhook POSTed to an inbound endpoint. */
export const inboundWebhookV1Schema = z
  .object({
    v: z.literal(1),
    endpoint: KEY,
    /** The sender's `webhook-id` (signed): the dedup key. */
    id: ID,
    /** The body; a top-level `correlation` string, if any, answers an earlier call (wait_for). */
    body: JsonObject,
    receivedAt: z.string().datetime(),
  })
  .strict();
const Address = z.object({ address: z.string().max(320), name: z.string().max(320).nullable() }).strict();

/** v1: one email taken in from a mailbox (IMAP) or a provider's inbound webhook (Mailgun). */
export const inboundEmailV1Schema = z
  .object({
    v: z.literal(1),
    mailbox: KEY,
    via: z.enum(["imap", "mailgun"]),
    /** Without angle brackets. A message without one gets a synthetic id from its source. */
    messageId: z.string().min(1).max(998),
    inReplyTo: z.string().max(998).nullable(),
    references: z.array(z.string().max(998)).max(50),
    from: Address.nullable(),
    to: z.array(z.string().max(320)).max(100),
    subject: z.string().max(998),
    /** The text part, truncated to 100 000 characters. */
    text: z.string().max(100_000),
    /** Attachments are described, not kept. */
    attachments: z
      .array(z.object({ filename: z.string().max(255).nullable(), contentType: z.string().max(255), size: z.number().int().min(0) }).strict())
      .max(100),
    receivedAt: z.string().datetime(),
  })
  .strict();
export type InboundEmailV1 = z.infer<typeof inboundEmailV1Schema>;

const Scalar = z.union([z.string().max(10_000), z.number(), z.boolean(), z.null()]);

/** v1: what `call_webhook` sends. `id` is the effect id, also the `webhook-id` / Idempotency-Key. */
export const outboundWebhookV1Schema = z
  .object({
    v: z.literal(1),
    type: z.literal("automation.webhook"),
    id: ID,
    timestamp: z.string().datetime(),
    automation: AUTOMATION_KEY,
    run: z.string().uuid(),
    /** Answer with this in a callback body's `correlation` to resume a run waiting on it. */
    correlation: z.string().max(300),
    data: z.record(z.string(), Scalar),
  })
  .strict();
