import { NextResponse } from "next/server";
import { z } from "zod/v4";
import { SIGNATURE_HEADER } from "@codefox/shared/contracts/hmac.ts";
import {
  DEFAULT_MAX_SKEW_SECONDS,
  TIMESTAMP_HEADER,
} from "@codefox/shared/contracts/feed-client.ts";
import { appIdSchema } from "@codefox/shared/contracts/events.ts";
import { feedSecretFor, verifyFeedSignature } from "@/config/env";
import { db } from "@/db/client";
import { GrantRefused, linkAppIdentity } from "@/modules/grants/service";
import { getIdentity } from "@/modules/identities/service";

/**
 * `POST /api/link` — the assertion-flow link report,
 * called by `@codefox/shared/assertions`' `reportLink` after an app redeems an
 * assertion and creates (or finds) its own account for the identity.
 *
 * **This is not `/api/apps/link`.** Two callers, one purpose:
 *
 *  - `/api/apps/link` (legacy): products doing direct Google sign-in report
 *    `(provider, subject)`, because the Google `sub` is all they hold. Retires
 *    with the last direct-Google consumer.
 *  - `/api/link` (this): assertion consumers already hold the identity id —
 *    it is the assertion's `sub` — so the body carries `identityId` and no
 *    provider subject exists anywhere in the delegated flow.
 *
 * Both authenticate with the calling app's **feed secret** — the credential
 * the estate already provisions per app. The client registry's
 * `link_secret_encrypted` column stays the unused placeholder
 * `modules/oidc/clients.ts` documents: a per-client link secret would be a
 * second secret to hand out for zero added trust. A consumer passes its feed
 * secret as the shared client's `linkSecret`.
 *
 * A product can only ever link accounts in *itself*: the `app` in the body
 * must be the one whose secret verified the signature.
 */
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  identityId: z.string().min(1).max(64),
  app: appIdSchema,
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

  // Signed over the **raw** body — re-serializing reorders keys and the
  // signature stops matching. The timestamp is inside the signed string so a
  // captured request dies with the ±300s window.
  if (!verifyFeedSignature(parsed.app, `${timestamp}.${raw}`, request.headers.get(SIGNATURE_HEADER))) {
    return NextResponse.json({ error: "bad_signature" }, { status: 401 });
  }

  // The caller read `identityId` off a verified assertion's `sub`, so a miss
  // here is a deleted identity or a caller bug — either way a distinct code
  // beats the FK violation it would otherwise become.
  if (!(await getIdentity(db, parsed.identityId))) {
    return NextResponse.json({ error: "unknown_identity" }, { status: 404 });
  }

  try {
    const result = await linkAppIdentity(db, {
      identityId: parsed.identityId,
      app: parsed.app,
      externalUserId: parsed.externalUserId,
    });
    return NextResponse.json({ identityId: parsed.identityId, ...result });
  } catch (error) {
    if (error instanceof GrantRefused) {
      return NextResponse.json({ error: error.code, message: error.message }, { status: 409 });
    }
    throw error;
  }
}
