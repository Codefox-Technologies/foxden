import { NextRequest, NextResponse } from "next/server";
import { safeEqual } from "@/common/crypto";
import { cloudtalkWebhookTokens, features } from "@/config/env";
import { cloudtalkIdempotencyKey } from "@/modules/capture/validation";
import { handleSignedWebhook } from "../signed-webhook";

export const runtime = "nodejs";

/**
 * CloudTalk → CRM call auto-log. CloudTalk Automations POST a call-completed
 * event with a STATIC shared token in the `X-CloudTalk-Token` header — they
 * don't HMAC-sign the body — so authenticity is a constant-time token compare
 * rather than a signature check. The CloudTalk call id (in the body) is the
 * idempotency key, so redelivery of the same call is a no-op.
 *
 * During a rotation the retiring token is accepted too
 * (CLOUDTALK_WEBHOOK_TOKEN_PREVIOUS), so the minutes between changing the box
 * and changing CloudTalk lose no call.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const tokens = cloudtalkWebhookTokens();
  return handleSignedWebhook(req, {
    enabled: features.cloudtalkWebhook(),
    secret: tokens[0],
    source: "cloudtalk",
    verify: (_rawBody, headers) => {
      const sent = headers.get("x-cloudtalk-token") ?? "";
      return tokens.some((token) => safeEqual(sent, token));
    },
    idempotencyKey: cloudtalkIdempotencyKey,
  });
}
