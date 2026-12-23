import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { publishedJwks } from "@/modules/keys/service";

/**
 * Publishes `active`, `next` and any `retired` key inside its grace window. `next` is published **before it
 * ever signs**, so a consumer that caches the JWKS already holds the key when a rotation starts using it. The
 * cache must be shorter than a retired key's grace window.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const keys = await publishedJwks(db);
  return NextResponse.json(
    { keys },
    {
      headers: {
        "content-type": "application/jwk-set+json",
        // Matches `JWKS_CACHE_MAX_AGE_MS` in the shared contract. Both ends state it, because a proxy can override
        // either alone.
        "cache-control": "public, max-age=300, must-revalidate",
      },
    },
  );
}
