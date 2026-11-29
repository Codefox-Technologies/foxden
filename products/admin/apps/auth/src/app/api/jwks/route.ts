import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { publishedJwks } from "@/modules/keys/service";

/**
 * `GET /.well-known/jwks.json` (rewritten here — see `next.config.mjs`).
 *
 * **The keyring has existed since the service was built and nothing served
 * it.** `publishedJwks` was written, tested and never called, which means every
 * verifier in the estate — `@codefox/shared/assertions`, and now the file
 * download grant — had no key to fetch. A signature nobody can check is not a
 * signature, so this route is what turns the whole EdDSA half of the contract
 * from designed into live.
 *
 * What it publishes is `active` + `next` + any `retired` key still inside its
 * grace window. `next` is published **before it ever signs**, which is the
 * entire point of a two-key ring: a consumer that caches the JWKS for five
 * minutes already holds the key by the time a rotation starts using it, so a
 * rotation never produces a window of `kid_unknown`.
 *
 * Public and unauthenticated, as a JWKS must be — it contains only public keys.
 * The cache header is the one number that matters here: it has to be shorter
 * than the grace window a retired key keeps, or a consumer can still be holding
 * a key the service has stopped honouring.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const keys = await publishedJwks(db);
  return NextResponse.json(
    { keys },
    {
      headers: {
        "content-type": "application/jwk-set+json",
        // Matches `JWKS_CACHE_MAX_AGE_MS` in the shared contract (300s). Both
        // ends state it: either end alone can be overridden by a proxy.
        "cache-control": "public, max-age=300, must-revalidate",
      },
    },
  );
}
