import { NextRequest, NextResponse } from "next/server";
import { verifySignature } from "@codefox/shared/contracts/hmac.ts";
import { env } from "@/config/env";
import {
  CORSAC_ACTIVITY_SIGNATURE_HEADER,
  corsacActivityIdempotencyKey,
} from "@/modules/capture/corsac-activity";
import { handleSignedWebhook } from "../../signed-webhook";

export const runtime = "nodejs";

/**
 * Corsac's public webhooks — `recipient.viewed`, the moment a signer first
 * opens a document (play 15), and `recipient.signed`, each signature as it
 * lands (FNC-116).
 *
 * The second Corsac receiver, and it cannot be the first one with a flag: that
 * route verifies the pair secret and keys on `payload.id`, while this system
 * signs with a secret Corsac minted for this endpoint and names the document
 * `documentId`. Same shell otherwise — feature gate, IP rate limit, constant-
 * time check over the raw body, body-derived idempotency key — and it
 * acknowledges before any matching happens, so Corsac's delivery never waits
 * on Fennec's work.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const secret = env().CORSAC_ACTIVITY_WEBHOOK_SECRET;
  return handleSignedWebhook(req, {
    enabled: Boolean(secret),
    secret,
    source: "corsac_activity",
    displaySource: "Corsac activity",
    verify: (rawBody, headers) =>
      verifySignature(rawBody, secret!, headers.get(CORSAC_ACTIVITY_SIGNATURE_HEADER)),
    idempotencyKey: corsacActivityIdempotencyKey,
  });
}
