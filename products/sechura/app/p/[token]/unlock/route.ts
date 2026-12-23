import { env } from "@/lib/config/env";
import { isSameOrigin, requestMeta } from "@/lib/auth/cookies";
import { TOKEN_RE } from "@/lib/public/links";
import { UNLOCK_TTL_MS, unlockCookieName, unlockPublicLink } from "@/lib/public/read";

export const dynamic = "force-dynamic";

/**
 * The unlock cookie is scoped to this link's path and lasts 12 hours; it names the link and its password
 * version, so a new password or a revoke ends it. Same-origin only.
 */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  const base = env().BASE_URL;
  // An embedded view goes back to its embed page: the plain page refuses to be framed (proxy.ts).
  let embed = false;
  const back = (pw?: string, cookie?: string) => new Response(null, { status: 303, headers: {
    Location: `${base}/p/${TOKEN_RE.test(token) ? token : ""}${embed && TOKEN_RE.test(token) ? "/embed" : ""}${pw ? `?pw=${pw}` : ""}`,
    ...(cookie ? { "Set-Cookie": cookie } : {}),
  } });
  if (!TOKEN_RE.test(token) || !isSameOrigin(req)) return back();
  const form = await req.formData().catch(() => null);
  embed = form?.get("embed") === "1";
  const password = form?.get("password");
  if (typeof password !== "string" || !password) return back("wrong");
  const r = await unlockPublicLink(token, password, requestMeta(req));
  if (!r.ok) return back(r.status === "wrong" ? "wrong" : r.status === "locked" ? "locked" : r.status === "rate_limited" ? "limited" : undefined);
  const secure = base.startsWith("https") ? "; Secure" : "";
  return back(undefined, `${unlockCookieName}=${r.cookie}; Path=/p/${token}; Max-Age=${Math.floor(UNLOCK_TTL_MS / 1000)}; HttpOnly; SameSite=Lax${secure}`);
}
