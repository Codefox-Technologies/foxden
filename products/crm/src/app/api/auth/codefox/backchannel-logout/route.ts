import { createCodefoxLogoutVerifier } from "@codefox/shared/auth/codefox-client.ts";
import { codefoxAuthConfig } from "@/config/env";
import { db } from "@/db/client";
import { destroySessionsBySid } from "@/modules/auth/service";

export const runtime = "nodejs";

const NO_STORE = { "cache-control": "no-store" };

let verifier: { issuer: string; verify: ReturnType<typeof createCodefoxLogoutVerifier> } | null = null;

/**
 * `POST /api/auth/codefox/backchannel-logout`: Admin saying a browser signed out of the suite (OpenID Connect
 * Back-Channel Logout, amendment S3), the same answer the product kit gives (`backchannelLogout` in
 * `@codefox/shared/auth/product-auth`). Server to server, so no Origin rule and no cookie: the signed logout
 * token is the whole authority. It ends every Fennec session carrying the token's `sid` and answers 200; a
 * token that does not verify gets 400 and changes nothing.
 */
export async function POST(req: Request): Promise<Response> {
  const config = codefoxAuthConfig();
  if (!config) return Response.json({ error: "not_configured" }, { status: 404, headers: NO_STORE });
  if (verifier?.issuer !== config.issuer) verifier = { issuer: config.issuer, verify: createCodefoxLogoutVerifier(config) };
  const form = await req.formData().catch(() => null);
  const token = form?.get("logout_token");
  if (typeof token !== "string" || !verifier.verify) {
    return Response.json({ error: "invalid_request" }, { status: 400, headers: NO_STORE });
  }
  const checked = await verifier.verify(token);
  if (!checked.ok) {
    console.warn(`[auth] logout token refused: ${checked.code}`);
    return Response.json({ error: "invalid_request" }, { status: 400, headers: NO_STORE });
  }
  const ended = await destroySessionsBySid(db, checked.sid);
  console.info(`[auth] suite sign-out ended ${ended} session(s)`);
  return new Response(null, { status: 200, headers: NO_STORE });
}
