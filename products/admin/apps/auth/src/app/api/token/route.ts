import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { redeemCode } from "@/modules/oidc/issuance";
import { TOKEN_RATE_LIMIT, TOKEN_RATE_WINDOW_MS, tokenRequestSchema } from "@/modules/oidc/validation";
import { boundedJson } from "@codefox/shared/http/body";

/**
 * `POST /api/token` — the server-to-server half of the flow. A registered app
 * exchanges an authorization code (with its PKCE verifier) for a single,
 * audience-bound, ≤120-second assertion.
 *
 * The engine is `redeemCode`; this route is transport: parse, rate-limit per
 * client, map the result to a status. **Error bodies carry a code and nothing
 * else** — no email, no identity id, no echo of the input — so a refusal cannot
 * become a place to put an address into a log.
 */
export const dynamic = "force-dynamic";

/**
 * Per-`client_id` rate limit, in-process.
 *
 * The estate runs one container per stack, so an in-memory bucket is the whole
 * limiter — it does not need to survive a restart (a restart resets the window
 * to empty, which is strictly safer) and there is no second replica to share it
 * with. A distributed limiter here would be new infrastructure bought for a
 * property a single process already has.
 */
const buckets = new Map<string, { count: number; resetAt: number }>();

function rateLimited(clientId: string, now: number): boolean {
  const bucket = buckets.get(clientId);
  if (!bucket || now >= bucket.resetAt) {
    buckets.set(clientId, { count: 1, resetAt: now + TOKEN_RATE_WINDOW_MS });
    return false;
  }
  bucket.count += 1;
  return bucket.count > TOKEN_RATE_LIMIT;
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await boundedJson(request, 16384);
  } catch {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  const parsed = tokenRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  if (rateLimited(parsed.data.client_id, Date.now())) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  const result = await redeemCode(db, {
    code: parsed.data.code,
    codeVerifier: parsed.data.code_verifier,
    clientId: parsed.data.client_id,
    audience: parsed.data.audience,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.code }, { status: 400 });
  }

  // `no-store`: an assertion is single-use and short-lived, and a cached token
  // response is a token lying in a proxy.
  //
  // The same JWT under three keys, deliberately. `assertion` is the frozen
  // contract's name and what `@codefox/shared/assertions` reads today, so it
  // stays and nothing in the estate has to move at once. `id_token` and
  // `token_type` are what a conformant OIDC client looks for — and the payload
  // has always been an ID token in everything but its label: `iss`, `aud`,
  // `sub`, `exp`, identity claims, signed with the published keyring. Emitting
  // both is what lets a product swap a hand-written client leg for a library
  // in its own PR rather than in a flag-day across five products.
  //
  // There is no `access_token`. Nothing in the estate accepts one — no
  // userinfo, no resource server on this issuer — and returning a token no
  // endpoint honours would invite a client to send it somewhere.
  return NextResponse.json(
    {
      assertion: result.assertion,
      id_token: result.assertion,
      token_type: "Bearer",
      expires_in: result.expiresIn,
    },
    { headers: { "cache-control": "no-store" } },
  );
}
