import { resetPassword } from "@/lib/password-accounts";
import { passwordLockout, clientIp } from "@/lib/password-lockout";
import { guard, readForm, seeOther, withParam } from "@/lib/password-routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** No session is minted here, so a deactivated account gets a new password and still cannot get in. */
export async function POST(req: Request) {
  const fields = await readForm(req);
  const token = fields.token ?? "";
  const back = `/signin?reset=${encodeURIComponent(token)}`;
  const refused = guard(req, { bucket: "reset", max: 20, back });
  if (refused) return refused;
  if ((fields.password ?? "") !== (fields.confirm ?? "")) {
    return seeOther(req, withParam(back, "error", "mismatch"));
  }
  const result = await resetPassword({ token, password: fields.password ?? "" });
  if (!result.ok) return seeOther(req, withParam(back, "error", result.error));
  await passwordLockout.recordSuccess(result.user.email, clientIp(req.headers));
  return seeOther(req, "/signin?notice=password_set");
}
