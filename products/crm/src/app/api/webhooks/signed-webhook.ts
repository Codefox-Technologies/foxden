import { NextRequest, NextResponse } from "next/server";
import { verifyHmacSignature } from "@/common/crypto";
import { db } from "@/db/client";
import { clientIp } from "@/lib/client-ip";
import { rateLimit } from "@/lib/rate-limit";
import { recordWebhookDelivery, type WebhookSource } from "@/modules/capture/service";

/**
 * The one trust boundary for capture webhooks: feature gate, IP rate limit, constant-time check over the
 * raw body, JSON parse, idempotent delivery. The idempotency key always comes from the body, never a
 * client header; a source that can't produce one is a 400. A provider that can't HMAC-sign supplies its
 * own `verify`.
 */
interface SignedWebhookConfig {
  enabled: boolean;
  secret: string | undefined;
  source: WebhookSource;
  /** Optional public name when the persisted source is a compatibility id. */
  displaySource?: string;
  /** Omit to use the default `x-codefox-signature` HMAC verification against `secret`. */
  verify?: (rawBody: string, headers: Headers) => boolean;
  /**
   * A check of the authenticated body that can refuse it before anything is stored: a correctly signed call
   * for another tenant is not ours to file. Returns the refusal, or null to carry on.
   */
  admit?: (payload: Record<string, unknown>) => NextResponse | null;
  /** Null: reject as 400. */
  idempotencyKey: (payload: Record<string, unknown>, rawBody: string) => string | null;
  /**
   * Resolve what can only be judged now, and take it off the body. The partner-intake token is short-lived
   * and the worker may run late, which would cost a partner the credit. The resolved identity is stored; the
   * token is not.
   */
  transform?: (payload: Record<string, unknown>) => Record<string, unknown>;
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
  // Must go through clientIp(): the left-most X-Forwarded-For hop lets a caller mint a fresh bucket per
  // request.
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

  // AFTER the idempotency key: it describes what was sent, not what we kept.
  const stored = config.transform ? config.transform(payload) : payload;

  const deliveryId = await db.transaction((tx) =>
    recordWebhookDelivery(tx, config.source, idempotencyKey, stored),
  );

  const receipt = config.receipt ? await config.receipt(stored) : {};
  return NextResponse.json({ accepted: true, replay: deliveryId === null, ...receipt }, { status: 202 });
}
