import { createCodefoxLogoutVerifier } from "@codefox/shared/auth/codefox-client.ts";
import { codefoxAuthConfig } from "@/lib/codefox-sso";
import { recordCodefoxSignOut } from "@/lib/codefox-signout";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

let verifier: { issuer: string; verify: ReturnType<typeof createCodefoxLogoutVerifier> } | null = null;

/**
 * OpenID Connect Back-Channel Logout from Admin. The signed logout token is the whole authority, so there is
 * no Origin rule and no cookie. A list that cannot be written gets 500, so Admin logs the miss rather than
 * believing it delivered.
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
  try {
    await recordCodefoxSignOut(checked.sid);
  } catch (err) {
    console.error("[auth] suite sign-out not recorded:", err instanceof Error ? err.message : String(err));
    return Response.json({ error: "not_recorded" }, { status: 500, headers: NO_STORE });
  }
  console.info("[auth] suite sign-out recorded; that browser's sessions end on their next request");
  return new Response(null, { status: 200, headers: NO_STORE });
}
