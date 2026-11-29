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
 * The `webhook.deliver` job handler: one signed POST per attempt. The body
 * is the event payload JSON; `X-Corsac-Signature: sha256=<hex>` is an HMAC
 * over the raw body with the webhook's secret. Every attempt that reaches
 * the endpoint records a webhook_deliveries row; a non-2xx throws so the
 * outbox retries with backoff (maxAttempts 8, set at enqueue).
 *
 * The SSRF guard and the connection share ONE resolution: the guard
 * returns the vetted addresses and the socket dials exactly those (see
 * pinnedPost) — fetch() was ruled out because its independent DNS lookup
 * reopens the rebinding TOCTOU the guard exists to close.
 */

const DELIVERY_TIMEOUT_MS = 10_000;
const SNIPPET_MAX_CHARS = 500;

export interface WebhookDeliveryPayload {
  webhookId: string;
  event: string;
  payload: Record<string, unknown>;
}

/** Production resolver: the SSRF guard itself. Tests inject a pinning stub. */
export type ResolveUrl = (url: string) => Promise<ResolvedAddress[]>;

export function registerWebhookHandlers(): void {
  registerHandler("webhook.deliver", async (p, job) =>
    runWebhookDelivery(db, p as unknown as WebhookDeliveryPayload, { attempt: job.attempts }));
}

/**
 * Corsac's address-pinned POST: `@codefox/shared/net/outbound.ts` does the
 * work (dial the vetted IP, Host/SNI from the URL, never follow a redirect,
 * cap the response at 64 KiB); only the timeout wording is Corsac's, and it
 * reaches the operator through a failed delivery attempt.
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
  if (!hook || !hook.enabled) return; // deleted or disabled since enqueue — drop quietly
  if (playgroundOn()) return; // the playground calls out to nobody (lib/playground.ts)

  // Guarded again at send time (DNS may have been re-pointed at something
  // internal since registration), and the vetted addresses are the ONLY
  // ones dialed. Throws BEFORE any request is made.
  const resolveUrl = opts.resolveUrl ?? ((u: string) => resolveDeliverableUrl(u));
  const addrs = await resolveUrl(hook.url);

  const body = JSON.stringify(payload);
  const deliveryId = newId("dlv");
  const res = await pinnedPost({
    url: new URL(hook.url),
    address: addrs[0].address,
    // `X-Corsac-Signature: sha256=<hex>` over the raw body, no timestamp: the format subscribers verify.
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
