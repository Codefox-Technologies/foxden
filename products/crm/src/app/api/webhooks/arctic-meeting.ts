import { NextRequest, NextResponse } from "next/server";
import { SIGNATURE_HEADER, verifySignature } from "@codefox/shared/contracts/hmac.ts";
import { arcticWebhookSecrets } from "@/config/env";
import { arcticMeetingIdempotencyKey } from "@/modules/capture/arctic-webhook";
import { handleSignedWebhook } from "./signed-webhook";

export async function handleArcticMeetingWebhook(req: NextRequest): Promise<NextResponse> {
  const secrets = arcticWebhookSecrets();
  return handleSignedWebhook(req, {
    enabled: secrets.length > 0,
    secret: secrets[0],
    source: "recall",
    displaySource: "Arctic",
    verify: (rawBody, headers) =>
      // The suite's verifier, not a local copy: constant-time, over the RAW body.
      secrets.some((secret) => verifySignature(rawBody, secret, headers.get(SIGNATURE_HEADER))),
    // Fennec has no per-person access, so a meeting not shared with the whole org is refused at the door,
    // before its content is stored. Only a `meeting.enhanced` carries a level; a withdrawal names an id alone
    // and is always admitted.
    admit: (payload) =>
      payload.type === "meeting.enhanced" && typeof payload.visibility === "string" && payload.visibility !== "org"
        ? NextResponse.json({ error: "meeting_not_exportable: Fennec accepts org meetings only" }, { status: 422 })
        : null,
    idempotencyKey: arcticMeetingIdempotencyKey,
  });
}
