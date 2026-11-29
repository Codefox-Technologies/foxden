import { eq } from "drizzle-orm";
import { SIGNATURE_HEADER } from "@codefox/shared/contracts/hmac.ts";
import { judgeStatus, signedHeaders } from "@codefox/shared/net/signature-profile.ts";
import { writeAudit } from "@/lib/audit/write";
import { decryptSecret } from "@/lib/crypto/secretbox";
import { db } from "@/lib/db/client";
import { destinations, type DestinationConfig } from "@/lib/db/schema";
import type { DeliveryContext, RecipientDeliveryContext } from "./deliver";
import { type DeliveryEvent, redactRequestHeaders, renderRecipientEnvelope, renderResponseEnvelope, scrubResponseBody } from "./envelope";
import { pinnedPost, resolveOutboundUrl } from "./outbound";

/** §14 limits shared imports to /contracts/hmac — the timestamp header stays local. */
const TIMESTAMP_HEADER = "x-codefox-timestamp";

/** What an attempt row may record about one try — signature already redacted, body already scrubbed. */
export interface AttemptDetail {
  statusCode?: number;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  responseBody?: string;
}

/** Retryable HTTP failure, carrying the detail so deliver.ts records it on the attempt row. */
export class DeliveryHttpError extends Error {
  constructor(
    public detail: AttemptDetail,
    message: string,
  ) {
    super(message);
  }
}

export type WebhookOutcome = { outcome: "delivered" | "gone"; detail: AttemptDetail };

/**
 * Deliver one webhook: render the envelope ONCE (response- or
 * recipient-subject, per the context), sign those exact bytes per the
 * destination's profile, and POST through the outbound guard with the
 * connection pinned at the vetted address.
 *
 * Profiles: `den` signs the raw body with no timestamp header (what Fennec's
 * receiver verifies today); `standard` signs `signedBodyPayload(ts, body)`
 * and sends the timestamp (in seconds) so receivers can enforce the 300 s
 * replay window.
 *
 * 2xx delivers; 410 auto-disables the destination (`receiver_gone`, ruling 5)
 * and returns `gone` — terminal, no retry; anything else throws
 * `DeliveryHttpError` so the job rides Corsac's backoff. An
 * `OutboundBlockedError` propagates the same way — retry/dead like any
 * failure. The secret is decrypted here and never logged or echoed.
 */
export async function deliverWebhook(
  ctx: DeliveryContext | RecipientDeliveryContext,
  config: Extract<DestinationConfig, { type: "webhook" }>,
  opts: { resolveUrl?: (u: string) => Promise<Array<{ address: string; family: number }>>; now?: Date } = {},
): Promise<WebhookOutcome> {
  const now = opts.now ?? new Date();
  const body = "response" in ctx
    ? await renderResponseEnvelope(ctx, ctx.delivery.event as DeliveryEvent, now)
    : renderRecipientEnvelope({ delivery: ctx.delivery, form: ctx.form, recipient: ctx.recipient, event: ctx.delivery.event as DeliveryEvent, emittedAt: now });
  const secret = decryptSecret(config.secretEnc);
  const headers = signedHeaders({
    body,
    secret,
    now,
    headers: { "content-type": "application/json" },
    profile:
      config.profile === "den"
        ? { kind: "body", header: SIGNATURE_HEADER }
        : { kind: "timestamped", header: SIGNATURE_HEADER, timestampHeader: TIMESTAMP_HEADER },
  });

  const addrs = await (opts.resolveUrl ?? resolveOutboundUrl)(config.url);
  const res = await pinnedPost({ url: new URL(config.url), address: addrs[0].address, headers, body });

  const detail: AttemptDetail = {
    statusCode: res.status,
    requestHeaders: redactRequestHeaders(headers),
    responseHeaders: res.headers,
    responseBody: scrubResponseBody(res.body, "response" in ctx ? ctx.answers : []),
  };
  const verdict = judgeStatus(res.status);
  if (verdict.ok) return { outcome: "delivered", detail };
  if (verdict.gone) {
    // The receiver said gone for good — disable rather than hammer it (ruling 5).
    await db
      .update(destinations)
      .set({ enabled: false, disabledReason: "receiver_gone", updatedAt: new Date() })
      .where(eq(destinations.id, ctx.destination.id));
    await writeAudit(db, {
      actor: { type: "system" },
      action: "destination.auto_disable",
      targetType: "destination",
      targetId: ctx.destination.id,
      meta: { formId: ctx.destination.formId, statusCode: 410 },
    });
    return { outcome: "gone", detail };
  }
  throw new DeliveryHttpError(detail, `webhook returned ${res.status}`);
}
