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
 * The link report of the assertion flow (`reportLink` in `@codefox/shared/assertions`). **Not
 * `/api/apps/link`**, where a product with its own Google client reports `(provider, subject)`; here the
 * caller holds the identity id, the assertion's `sub`.
 * Both authenticate with the calling app's **feed secret**; `link_secret_encrypted` stays unused
 * (`modules/oidc/clients.ts`). The `app` in the body must be the one whose secret verified, so a product can
 * only link accounts in *itself*.
 */
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  identityId: z.string().min(1).max(64),
  app: appIdSchema,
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

  // Signed over the **raw** body: re-serializing reorders keys and the signature stops matching. The timestamp
  // is in the signed text, so a captured request dies with the 300 s window.
  if (!verifyFeedSignature(parsed.app, `${timestamp}.${raw}`, request.headers.get(SIGNATURE_HEADER))) {
    return NextResponse.json({ error: "bad_signature" }, { status: 401 });
  }

  // A deleted identity or a caller bug: its own code instead of a foreign key violation.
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
