import { authorizePassword } from "@/lib/password-accounts";
import { clientIp } from "@/lib/password-lockout";
import { guard, landing, readForm, seeOther, signedIn, withParam } from "@/lib/password-routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The sign-in screen's password form. Under `/api/auth/` so the middleware
 * matcher's exclusion covers it; a static segment wins over Auth.js's
 * `[...nextauth]` catch-all beside it. The check is `authorizePassword`, the
 * same one the Credentials provider runs, including its lockout.
 */
export async function POST(req: Request) {
  const refused = guard(req, { bucket: "signin", max: 60, back: "/signin" });
  if (refused) return refused;
  const fields = await readForm(req);
  const result = await authorizePassword({
    email: fields.email ?? "",
    password: fields.password ?? "",
    ip: clientIp(req.headers),
  });
  if (!result.ok) {
    const code = result.reason === "locked" ? "locked" : result.reason === "denied" ? "AccessDenied" : "CredentialsSignin";
    return seeOther(req, withParam("/signin", "error", code));
  }
  return signedIn(req, result.user, landing(fields));
}
