import { NextRequest, NextResponse } from "next/server";
import { SIGNATURE_HEADER, verifySignature } from "@codefox/shared/contracts/hmac.ts";
import { env } from "@/config/env";
import { corsacDocumentIdempotencyKey } from "@/modules/capture/corsac-document";
import { handleSignedWebhook } from "../signed-webhook";

export const runtime = "nodejs";

/**
 * Corsac Sign's `document.completed`, on the shared contract.
 *
 * Same shell as the Arctic receiver and deliberately so: one trust boundary
 * (feature gate, IP rate limit, constant-time check over the RAW body, body-
 * derived idempotency key), one schema, one place a mistake could live.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const secret = env().CORSAC_WEBHOOK_SECRET;
  return handleSignedWebhook(req, {
    enabled: Boolean(secret),
    secret,
    source: "corsac",
    displaySource: "Corsac",
    verify: (rawBody, headers) =>
      verifySignature(rawBody, secret!, headers.get(SIGNATURE_HEADER)),
    idempotencyKey: corsacDocumentIdempotencyKey,
  });
}
