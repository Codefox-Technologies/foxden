import { NextRequest, NextResponse } from "next/server";
import { sha256Hex } from "@/common/crypto";
import { env, features } from "@/config/env";
import { db } from "@/db/client";
import { leadExtras } from "@/modules/capture/service";
import { resolvePartnerIntake, websiteExtras } from "@/modules/capture/validation";
import { verifyIntakeToken } from "@/modules/portal/intake-token";
import { handleSignedWebhook } from "../signed-webhook";

export const runtime = "nodejs";

/**
 * HMAC-SHA256 over the raw body:
 *   X-Codefox-Signature: sha256=<hex hmac of body with WEBSITE_WEBHOOK_SECRET>
 * The idempotency key is the sha256 of the signed body, never a client header, which would let a captured
 * body be replayed.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  return handleSignedWebhook(req, {
    enabled: features.websiteWebhook(),
    secret: env().WEBSITE_WEBHOOK_SECRET,
    source: "website",
    idempotencyKey: (_payload, rawBody) => sha256Hex(rawBody),
    // A partner referral's token is traded for the partner's identity here and never stored: see `transform`.
    transform: (payload) => resolvePartnerIntake(payload, verifyIntakeToken),
    // The keys Fennec does not keep: neither the contract's nor a lead custom field's, or a value that does
    // not fit it.
    receipt: async (payload) => ({ ignored: (await leadExtras(db, websiteExtras(payload))).ignored }),
  });
}
