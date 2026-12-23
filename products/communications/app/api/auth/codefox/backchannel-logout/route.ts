import { createCodefoxLogoutVerifier } from "@codefox/shared/auth/codefox-client.ts";
import { revokeSessionsBySid } from "@/lib/auth/service";
import { codefoxAuthConfig } from "@/lib/config";
import { getDatabase } from "@/lib/db/client";

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

let verifier: { issuer: string; verify: ReturnType<typeof createCodefoxLogoutVerifier> } | null = null;

/** Server to server, so no Origin rule and no cookie: the signed logout token is the whole authority. */
export async function POST(request: Request): Promise<Response> {
  const auth = codefoxAuthConfig();
  if (!auth) return Response.json({ error: "not_configured" }, { status: 404, headers: NO_STORE });
  if (verifier?.issuer !== auth.issuer) verifier = { issuer: auth.issuer, verify: createCodefoxLogoutVerifier(auth) };
  const form = await request.formData().catch(() => null);
  const token = form?.get("logout_token");
  if (typeof token !== "string" || !verifier.verify) {
    return Response.json({ error: "invalid_request" }, { status: 400, headers: NO_STORE });
  }
  const checked = await verifier.verify(token);
  if (!checked.ok) {
    console.warn(`[auth] logout token refused: ${checked.code}`);
    return Response.json({ error: "invalid_request" }, { status: 400, headers: NO_STORE });
  }
  const ended = await revokeSessionsBySid(getDatabase(), checked.sid);
  console.info(`[auth] suite sign-out ended ${ended} session(s)`);
  return new Response(null, { status: 200, headers: NO_STORE });
}
