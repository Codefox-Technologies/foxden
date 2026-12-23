import { cookies } from "next/headers";
import type { Id } from "@/lib/core/types";
import { env } from "@/lib/config/env";
import { withCommandTx } from "@/lib/db/tx";
import { recordSecurityEvent, recordSecurityEventNow } from "@/lib/audit/security";
import { requestMeta, setSessionCookie } from "./cookies";
import type { SignInIntent } from "./oauth-cookie";
import { reauthPath, stampReauth } from "./reauth";
import { createSession, SESSION_COOKIE, type SignInMethod } from "./session";

/** The destination has already passed safeReturnPath. */
export async function finishSignIn(req: Request, principalId: Id, method: SignInMethod, intent: SignInIntent, returnTo?: string | null): Promise<Response> {
  const back = (path: string) => Response.redirect(new URL(path, env().BASE_URL), 303);
  if (intent === "reauth") {
    const token = (await cookies()).get(SESSION_COOKIE)?.value;
    const ok = token ? await withCommandTx(async (tx) => {
      const stamped = await stampReauth(tx, token, principalId);
      if (stamped) await recordSecurityEvent(tx, { kind: "reauth.confirmed", actorId: principalId, channel: "ui", subjectId: principalId, detail: { method }, meta: requestMeta(req) });
      return stamped;
    }) : false;
    if (!ok) {
      await recordSecurityEventNow({ kind: "sign_in.failed", channel: "ui", subjectId: principalId, detail: { method, reason: "reauth_mismatch" }, meta: requestMeta(req) });
      return back(reauthPath("error=mismatch", returnTo));
    }
    return back(reauthPath("confirmed=1", returnTo));
  }
  const { token } = await withCommandTx((tx) => createSession(tx, principalId, method, requestMeta(req)));
  await setSessionCookie(token);
  return back(returnTo ?? "/");
}
