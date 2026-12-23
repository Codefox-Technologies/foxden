import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { currentActor, isSameOrigin, requestMeta } from "@/lib/auth/cookies";
import { finishSignIn } from "@/lib/auth/finish";
import { signInWithPassword } from "@/lib/auth/password";
import { reauthPath } from "@/lib/auth/reauth";
import { recordSecurityEventNow } from "@/lib/audit/security";
import { env } from "@/lib/config/env";

export const dynamic = "force-dynamic";

const IP_LIMIT = { max: 10, windowMs: 15 * 60 * 1000 };

/** Limited per IP here and per credential in the database (lib/auth/password). One answer for every refusal. */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  const form = await req.formData().catch(() => null);
  if (!form) return new Response("Invalid form", { status: 400 });
  const intent = form.get("intent") === "reauth" ? "reauth" : "signin";
  const next = safeReturnPath(form.get("next"));
  const failed = intent === "reauth" ? reauthPath("error=password", next) : "/login?error=password" + (next ? `&next=${encodeURIComponent(next)}` : "");
  const back = (path: string) => Response.redirect(new URL(path, env().BASE_URL), 303);

  if (!rateLimit("sechura.password", requestMeta(req).ip ?? "unknown", IP_LIMIT)) return back(failed);
  // A re-auth is always for the signed-in person: the address comes from the session, not the form.
  const email = intent === "reauth" ? ((await currentActor())?.principal.email ?? "") : String(form.get("email") ?? "");
  const result = await signInWithPassword(email, String(form.get("password") ?? ""));
  if (!result.ok) {
    // Every refusal writes the same row shape (the holder when there is one, never the typed address).
    await recordSecurityEventNow({ kind: "sign_in.failed", channel: "ui", subjectId: result.principalId, meta: requestMeta(req), detail: {
      method: "password", intent, reason: result.locked ? "locked" : result.principalId ? "wrong_password" : "not_an_admin_or_unknown" } });
    return back(failed);
  }
  return finishSignIn(req, result.principalId, "password", intent, next);
}
