import { codefoxAdminAnswering, codefoxEndSessionUrl } from "@codefox/shared/auth/codefox-client.ts";
import { revokeSession } from "@/lib/auth/service";
import { requireSameOrigin } from "@/lib/auth/request";
import { codefoxAuthConfig, config } from "@/lib/config";
import { getDatabase } from "@/lib/db/client";
import { clearedStaffSessionCookie, requireStaff, staffToken } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { emptyInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

/**
 * Where the browser goes once this session is gone. A Codefox session (one carrying Admin's `sid`) goes on to
 * Admin's end-session (amendment S3, as the product kit signs out), which signs this browser out of every product
 * and returns it to `/login?signed_out=all`; without that, Admin's own session signs the person straight back in at
 * the next visit. Anything else, or any session while Admin is not answering (asked fresh, so a sign-out is never
 * sent to an Admin that went down a moment ago), lands on `/login?signed_out=1`. Never a bare `/login`: with Codefox
 * on, that page goes straight to Admin.
 */
async function afterSignOut(sid: string | null): Promise<string> {
  const base = config().BASE_URL;
  const auth = codefoxAuthConfig();
  if (sid && auth && (await codefoxAdminAnswering(auth.issuer, { fresh: true }))) {
    const returnTo = new URL("/login", base);
    returnTo.searchParams.set("signed_out", "all");
    return codefoxEndSessionUrl(auth, { returnTo: returnTo.href, hint: sid });
  }
  return new URL("/login?signed_out=1", base).toString();
}

export async function POST(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    // The shared rail signs out with a plain form POST, which is what arrives
    // before hydration: no JSON and no user header. Origin is already checked,
    // so revoke whoever the cookie names and send the browser on.
    const form = request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded");
    if (form) {
      const token = staffToken(request);
      const sid = token ? await revokeSession(db, token) : null;
      return new Response(null, {
        status: 303,
        headers: { location: await afterSignOut(sid), "set-cookie": clearedStaffSessionCookie() },
      });
    }
    emptyInputSchema.parse(await readJson(request));
    await requireStaff(request, db, true);
    const token = staffToken(request);
    const sid = token ? await revokeSession(db, token) : null;
    // `next` is where the page sends the browser (AppShell's sign-out): a full navigation, never a fetch.
    return dataResponse({ loggedOut: true, next: await afterSignOut(sid) }, {
      headers: { "set-cookie": clearedStaffSessionCookie() },
    });
  });
}
