import { NextResponse } from "next/server";
import { z } from "zod/v4";
import { SIGNATURE_HEADER } from "@codefox/shared/contracts/hmac.ts";
import { DEFAULT_MAX_SKEW_SECONDS, TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import { appIdSchema } from "@codefox/shared/contracts/events.ts";
import { feedSecretFor, verifyFeedSignature } from "@/config/env";
import { db } from "@/db/client";
import { GrantRefused, linkAppIdentity } from "@/modules/grants/service";
import { findBySsoSubject } from "@/modules/identities/service";

/**
 * A product reporting "the Google account `sub` is user `X` in my database".
 *
 * This is the other half of the control loop, and without it the console's
 * first grant to a new person is invisible forever: a grant necessarily
 * precedes the product account it grants access to, so its feed row carries the
 * `unlinked:` sentinel that no product user id matches. Linking re-emits the
 * grant with the real id.
 *
 * Called by Arctic and Fennec on the first SSO sign-in of an identity. Signed
 * with the calling app's own feed secret, so a product can only ever link
 * accounts in *itself* — the `app` in the body must be the one whose secret
 * verified the signature.
 */
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  app: appIdSchema,
  /** The provider subject the product authenticated. Never an email: the
   *  address is a display attribute and a product asserting one would be
   *  claiming an identity rather than reporting its own row. */
  provider: z.string().min(1).max(64),
  subject: z.string().min(1).max(255),
  /** The product's OWN user id, verbatim. */
  externalUserId: z.string().min(1).max(200),
});

export async function POST(request: Request) {
  const raw = await request.text();

  let parsed: z.infer<typeof bodySchema>;
  try {
    parsed = bodySchema.parse(JSON.parse(raw));
  } catch {
    return NextResponse.json({ error: "bad_body" }, { status: 400 });
  }

  if (!feedSecretFor(parsed.app)) {
    return NextResponse.json({ error: "no_feed_secret" }, { status: 403 });
  }

  const timestamp = request.headers.get(TIMESTAMP_HEADER);
  if (!timestamp || !/^\d+$/.test(timestamp)) {
    return NextResponse.json({ error: "bad_timestamp" }, { status: 401 });
  }
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > DEFAULT_MAX_SKEW_SECONDS) {
    return NextResponse.json({ error: "stale_request" }, { status: 401 });
  }

  // Signed over the **raw** body, not the re-serialized parse: re-serializing
  // reorders keys and the signature stops matching. The timestamp is prefixed
  // so a captured link request cannot be replayed indefinitely.
  if (
    !verifyFeedSignature(parsed.app, `${timestamp}.${raw}`, request.headers.get(SIGNATURE_HEADER))
  ) {
    return NextResponse.json({ error: "bad_signature" }, { status: 401 });
  }

  const identity = await findBySsoSubject(db, parsed.provider, parsed.subject);
  if (!identity) {
    // The product authenticated somebody this service has never seen. That is a
    // real state — a product with its own Google client can sign in users who
    // were never provisioned here — and it is not an error the product can fix,
    // so it gets a distinct code rather than a 500.
    return NextResponse.json({ error: "unknown_subject" }, { status: 404 });
  }

  try {
    const result = await linkAppIdentity(db, {
      identityId: identity.id,
      app: parsed.app,
      externalUserId: parsed.externalUserId,
    });
    return NextResponse.json({ identityId: identity.id, ...result });
  } catch (error) {
    if (error instanceof GrantRefused) {
      return NextResponse.json({ error: error.code, message: error.message }, { status: 409 });
    }
    throw error;
  }
}
