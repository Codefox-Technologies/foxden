import { NextRequest, NextResponse } from "next/server";
import { verifyHmacSignature } from "@/common/crypto";
import { db } from "@/db/client";
import { clientIp } from "@/lib/client-ip";
import { rateLimit } from "@/lib/rate-limit";
import { recordWebhookDelivery, type WebhookSource } from "@/modules/capture/service";

/**
 * Shared trust-boundary handler for per-source capture webhooks (website,
 * recall, cloudtalk). Every step that must stay correct — feature-gate, IP rate
 * limit, constant-time authenticity check over the raw body, JSON parse,
 * idempotent delivery — lives here once, so the routes can't drift. The
 * idempotency key is always derived from the body (never a client header); a
 * source that can't produce one (e.g. a missing id) is rejected as a 400.
 *
 * Authenticity defaults to an HMAC signature over the raw body (website,
 * recall). A source whose provider can't HMAC-sign (CloudTalk sends a static
 * header token) supplies its own `verify`; the shell around it is unchanged.
 */
interface SignedWebhookConfig {
  enabled: boolean;
  secret: string | undefined;
  /** Delivery source + rate-limit bucket. */
  source: WebhookSource;
  /** Optional public name when the persisted source is a compatibility id. */
  displaySource?: string;
  /**
   * Authenticity check over the raw body + headers. Omit to use the default
   * `x-codefox-signature` HMAC verification against `secret`.
   */
  verify?: (rawBody: string, headers: Headers) => boolean;
  /**
   * A check of the authenticated body that can refuse it before anything is
   * stored — Cape's org check: a correctly signed call for ANOTHER tenant is
   * still not ours to file. Returns the refusal, or null to carry on.
   */
  admit?: (payload: Record<string, unknown>) => NextResponse | null;
  /** Idempotency key from the body; null → reject as 400. */
  idempotencyKey: (payload: Record<string, unknown>, rawBody: string) => string | null;
  /**
   * Last step before the delivery is stored: resolve anything that can only be
   * judged NOW, and take it off the body.
   *
   * The partner-intake token is the case this exists for. It is short-lived by
   * design, and the worker runs whenever the worker runs — a queue backed up
   * past the token's life would silently cost a partner the credit on a referral
   * they really did make. Judging it at the door, where "the partner submitted
   * this a moment ago" is true, is the only place the expiry means what it says.
   * The resolved identity is stored; the token itself is not.
   */
  transform?: (payload: Record<string, unknown>) => Record<string, unknown>;
  /** More for the 202 the sender reads, from the stored body: the website's `ignored` keys (PART-10). */
  receipt?: (payload: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

export async function handleSignedWebhook(
  req: NextRequest,
  config: SignedWebhookConfig,
): Promise<NextResponse> {
  if (!config.enabled || !config.secret) {
    return NextResponse.json(
      { error: `${config.displaySource ?? config.source} webhook not configured` },
      { status: 503 },
    );
  }
  // Must go through clientIp(): reading the left-most X-Forwarded-For hop
  // directly let a caller rotate one header to mint a fresh bucket per
  // request, which made this limit inert.
  const ip = clientIp(req.headers);
  if (!rateLimit(`wh-${config.source}:${ip}`, 60, 60_000)) {
    return NextResponse.json({ error: "rate limited" }, { status: 429 });
  }

  const rawBody = await req.text();
  const authed = config.verify
    ? config.verify(rawBody, req.headers)
    : verifyHmacSignature(config.secret, rawBody, req.headers.get("x-codefox-signature"));
  if (!authed) {
    return NextResponse.json({ error: "invalid signature" }, { status: 401 });
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }

  const refused = config.admit?.(payload) ?? null;
  if (refused) return refused;

  const idempotencyKey = config.idempotencyKey(payload, rawBody);
  if (!idempotencyKey) {
    return NextResponse.json({ error: "invalid payload" }, { status: 400 });
  }

  // AFTER the idempotency key, which is the hash of the signed body: the key has
  // to describe what was sent, not what we kept.
  const stored = config.transform ? config.transform(payload) : payload;

  const deliveryId = await db.transaction((tx) =>
    recordWebhookDelivery(tx, config.source, idempotencyKey, stored),
  );

  const receipt = config.receipt ? await config.receipt(stored) : {};
  return NextResponse.json({ accepted: true, replay: deliveryId === null, ...receipt }, { status: 202 });
}
