import { NextRequest, NextResponse } from "next/server";
import { SIGNATURE_HEADER, verifySignature } from "@codefox/shared/contracts/hmac.ts";
import { orgIdForDomain } from "@codefox/shared/tenancy";
import { allowedEmailDomains, env, features } from "@/config/env";
import { capeIdempotencyKey } from "@/modules/capture/cape-call";
import { handleSignedWebhook } from "../signed-webhook";

export const runtime = "nodejs";

/**
 * Cape Calls' `call.completed` / `call.analyzed` / `call.deleted`, on the shared contract (stage 9).
 *
 * The Corsac shell, deliberately: feature gate, IP rate limit, constant-time check over the RAW body, body-derived
 * idempotency key. One addition, before anything is stored: the event must be for THIS Fennec's organisation. The
 * pair secret proves the sender is our Cape; the org is what keeps a Cape serving several clients from filing one
 * client's calls into another's CRM.
 *
 * The organisation is this instance's first sign-in domain. With none there is
 * no organisation to match, so every event is refused with a line in the log
 * (Corwin). It used to fall back to codefox.ai, which filed Codefox's
 * calls into any instance that had left the list blank.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const secret = env().CAPE_FENNEC_SECRET;
  const domain = allowedEmailDomains()[0];
  const ownOrg = domain ? orgIdForDomain(domain) : null;
  return handleSignedWebhook(req, {
    enabled: features.capeWebhook(),
    secret,
    source: "cape",
    displaySource: "Cape",
    verify: (rawBody, headers) => verifySignature(rawBody, secret!, headers.get(SIGNATURE_HEADER)),
    admit: (payload) => {
      if (ownOrg === null) {
        console.error("[cape] refused an event: ALLOWED_EMAIL_DOMAINS is empty, so this Fennec has no organisation to match Cape's events to.");
        return NextResponse.json({ error: "no organisation configured" }, { status: 503 });
      }
      return payload.orgId === ownOrg ? null : NextResponse.json({ error: "wrong organisation" }, { status: 403 });
    },
    idempotencyKey: capeIdempotencyKey,
  });
}
