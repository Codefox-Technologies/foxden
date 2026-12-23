import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { redeemCode } from "@/modules/oidc/issuance";
import { TOKEN_RATE_LIMIT, TOKEN_RATE_WINDOW_MS, tokenRequestSchema } from "@/modules/oidc/validation";
import { boundedJson } from "@codefox/shared/http/body";

/**
 * Exchanges an authorization code (with its PKCE verifier) for one audience-bound assertion of at most 120
 * seconds. **Error bodies carry a code and nothing else**: no email, no identity id, no echo of the input.
 */
export const dynamic = "force-dynamic";

/** Per `client_id`, in-process: Admin runs as one container, and a restart only empties the window. */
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
    redirectUri: parsed.data.redirect_uri,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.code }, { status: 400 });
  }

  // `no-store`: a cached token response is a token lying in a proxy.
  // The same JWT under two names on purpose: `assertion` is what `@codefox/shared/assertions` reads, `id_token`
  // and `token_type` are what a standard OIDC client looks for. There is no `access_token`, because no endpoint
  // accepts one.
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
