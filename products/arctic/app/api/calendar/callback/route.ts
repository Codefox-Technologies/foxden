import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { appBaseUrl, verifyState } from "@/lib/calendar";
import { exchangeCodeFor } from "@/lib/calendar-provider";
import { upsertCalendarConnection } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const base = appBaseUrl();
  const url = new URL(req.url);
  const state = verifyState(url.searchParams.get("state"));
  const home = state?.next === "booking" ? "/?view=booking&" : "/?";
  const back = (status: string) => NextResponse.redirect(`${base}${home}calendar=${status}`);

  if (url.searchParams.get("error")) return back("denied");

  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.redirect(`${base}/signin`);

  const code = url.searchParams.get("code");
  // The state must verify AND belong to the user who is signed in now (CSRF).
  if (!code || !state || state.userId !== ctx.userId) return back("error");

  try {
    // The provider comes from the signed state, never the query string: both providers share this redirect URI, so
    // a caller could have one provider's code exchanged with the other's client credentials.
    const tok = await exchangeCodeFor(state.provider, code);
    await upsertCalendarConnection({
      userId: ctx.userId,
      orgId: ctx.orgId,
      googleEmail: tok.email || ctx.email,
      refreshToken: tok.refreshToken,
      accessToken: tok.accessToken,
      tokenExpiry: tok.tokenExpiry,
      // Connecting imports events; automatic attendance is a separate choice. The store keeps the person's existing
      // rule when reconnecting.
      autoJoin: false,
      autoJoinRule: "none",
      grantedScopes: tok.grantedScopes,
      provider: state.provider,
    });

    return back("connected");
  } catch {
    return back("error");
  }
}
