import { pinnedPost as sharedPinnedPost } from "@codefox/shared/net/outbound.ts";
import { judgeStatus, signedHeaders } from "@codefox/shared/net/signature-profile.ts";
import { eq } from "drizzle-orm";
import { decryptSecret } from "@/lib/crypto/secretbox";
import { db, type Db } from "@/lib/db/client";
import { webhookDeliveries, webhooks } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { registerHandler } from "@/lib/jobs/handlers";
import { type ResolvedAddress, resolveDeliverableUrl } from "./service";
import { playgroundOn } from "@/lib/playground";

/**
 * `X-Corsac-Signature: sha256=<hex>` is an HMAC over the raw body. A non-2xx throws so the outbox retries. The
 * SSRF guard and the connection share one resolution: the socket dials exactly the vetted addresses. Never use
 * fetch(): its own DNS lookup reopens rebinding.
 */

const DELIVERY_TIMEOUT_MS = 10_000;
const SNIPPET_MAX_CHARS = 500;

interface WebhookDeliveryPayload {
  webhookId: string;
  event: string;
  payload: Record<string, unknown>;
}

/** In production the SSRF guard itself. */
type ResolveUrl = (url: string) => Promise<ResolvedAddress[]>;

export function registerWebhookHandlers(): void {
  registerHandler("webhook.deliver", async (p, job) =>
    runWebhookDelivery(db, p as unknown as WebhookDeliveryPayload, { attempt: job.attempts }));
}

/**
 * Dials the vetted IP, never follows a redirect, caps the response at 64 KiB. The timeout wording reaches the
 * operator.
 */
export function pinnedPost(args: {
  url: URL;
  address: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}): Promise<{ status: number; body: string }> {
  return sharedPinnedPost({ ...args, timeoutLabel: "webhook delivery" });
}

export async function runWebhookDelivery(
  dbx: Db,
  { webhookId, event, payload }: WebhookDeliveryPayload,
  opts: { attempt?: number; resolveUrl?: ResolveUrl } = {},
): Promise<void> {
  const [hook] = await dbx.select().from(webhooks).where(eq(webhooks.id, webhookId)).limit(1);
  if (!hook || !hook.enabled) return; // deleted or disabled since enqueue
  if (playgroundOn()) return; // the playground calls out to nobody

  // Guarded again at send time, because DNS may have been re-pointed since registration. Throws before any
  // request is made.
  const resolveUrl = opts.resolveUrl ?? ((u: string) => resolveDeliverableUrl(u));
  const addrs = await resolveUrl(hook.url);

  const body = JSON.stringify(payload);
  const deliveryId = newId("dlv");
  const res = await pinnedPost({
    url: new URL(hook.url),
    address: addrs[0].address,
    // No timestamp in the signature: the format subscribers verify.
    headers: signedHeaders({
      body,
      secret: decryptSecret(hook.secret),
      profile: { kind: "body", header: "x-corsac-signature" },
      headers: {
        "content-type": "application/json",
        "x-corsac-event": event,
        "x-corsac-delivery": deliveryId,
      },
    }),
    body,
    timeoutMs: DELIVERY_TIMEOUT_MS,
  });
  const { ok } = judgeStatus(res.status);
  const snippet = res.body.slice(0, SNIPPET_MAX_CHARS);

  await dbx.insert(webhookDeliveries).values({
    id: deliveryId,
    webhookId: hook.id,
    event,
    payload,
    attempt: opts.attempt ?? 1,
    statusCode: res.status,
    responseSnippet: snippet,
    deliveredAt: ok ? new Date() : null,
  });
  if (!ok) throw new Error(`webhook delivery to ${hook.url} failed: HTTP ${res.status}`);
}
