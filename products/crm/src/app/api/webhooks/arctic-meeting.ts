import { NextRequest, NextResponse } from "next/server";
import { SIGNATURE_HEADER, verifySignature } from "@codefox/shared/contracts/hmac.ts";
import { arcticWebhookSecrets } from "@/config/env";
import { arcticMeetingIdempotencyKey } from "@/modules/capture/arctic-webhook";
import { handleSignedWebhook } from "./signed-webhook";

/** Shared receiver behind the current Arctic route and the legacy alias. */
export async function handleArcticMeetingWebhook(req: NextRequest): Promise<NextResponse> {
  const secrets = arcticWebhookSecrets();
  return handleSignedWebhook(req, {
    enabled: secrets.length > 0,
    secret: secrets[0],
    source: "recall",
    displaySource: "Arctic",
    verify: (rawBody, headers) =>
      // The house verifier, not a Fennec-local copy: this is cross-product
      // traffic, and one implementation of the check is the whole point of
      // `@codefox/shared/contracts/hmac`. Constant-time, over the RAW body.
      secrets.some((secret) => verifySignature(rawBody, secret, headers.get(SIGNATURE_HEADER))),
    idempotencyKey: arcticMeetingIdempotencyKey,
  });
}
