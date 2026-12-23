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
 * Corsac's public webhooks: `recipient.viewed` and `recipient.signed`. Not the first receiver with a flag:
 * that one verifies the pair secret and keys on `payload.id`, this one signs with a secret Corsac minted
 * for this endpoint and names the document `documentId`. It acknowledges before any matching, so Corsac
 * never waits on Fennec.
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
