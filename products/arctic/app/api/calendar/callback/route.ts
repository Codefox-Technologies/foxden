import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { appBaseUrl, verifyState } from "@/lib/calendar";
import { exchangeCodeFor } from "@/lib/calendar-provider";
import { upsertCalendarConnection, upsertDriveConnection } from "@/lib/db";
import { grantedFeatures } from "@codefox/shared/integrations/scopes";
import { hasPhotoScope, refreshPeopleImagesForOrg } from "@/lib/people-images";
import { domainOf } from "@/lib/tenancy";

export const dynamic = "force-dynamic";

/** OAuth callback: exchange the code and store the user's calendar connection. */
export async function GET(req: Request) {
  const base = appBaseUrl();
  const url = new URL(req.url);
  const state = verifyState(url.searchParams.get("state"));
  // The recording import's Drive grant shares this redirect URI and is told apart by its signed state. It
  // writes drive_connections only: never the calendar row, whose sync a Drive consent must not start.
  if (state?.next === "drive") return driveCallback(req, state, base);

  // A flow that began on the Booking view returns to it, whatever its outcome.
  const home = state?.next === "booking" ? "/?view=booking&" : "/?";
  const back = (status: string) => NextResponse.redirect(`${base}${home}calendar=${status}`);

  if (url.searchParams.get("error")) return back("denied");

  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.redirect(`${base}/signin`);

  const code = url.searchParams.get("code");
  // The state must verify AND belong to the same user who's signed in now (CSRF).
  if (!code || !state || state.userId !== ctx.userId) return back("error");

  try {
    // The provider comes from the signed state, never from the query string:
    // both providers land on this one redirect URI, so an attacker-supplied
    // `?provider=` would let a code obtained from one IdP be exchanged against
    // the other's client credentials.
    const tok = await exchangeCodeFor(state.provider, code);
    await upsertCalendarConnection({
      userId: ctx.userId,
      orgId: ctx.orgId,
      googleEmail: tok.email || ctx.email,
      refreshToken: tok.refreshToken,
      accessToken: tok.accessToken,
      tokenExpiry: tok.tokenExpiry,
      // Connecting imports events. Automatic attendance needs a separate choice.
      // The store preserves the person's existing rule when reconnecting.
      autoJoin: false,
      autoJoinRule: "none",
      grantedScopes: tok.grantedScopes,
      provider: state.provider,
    });

    // First-connect photo import: when the directory scope was granted, pull
    // teammate/contact photos NOW rather than waiting for the weekly-stale
    // cron piggyback — otherwise every avatar renders initials until then.
    // Best-effort: a People API or Graph hiccup must not fail the OAuth round-trip.
    // Each provider's grant is read in its own vocabulary (`hasPhotoScope`).
    if (hasPhotoScope({ provider: state.provider, grantedScopes: tok.grantedScopes })) {
      try {
        await refreshPeopleImagesForOrg(
          ctx.orgId,
          tok.accessToken,
          domainOf(tok.email || ctx.email),
          state.provider,
        );
      } catch (err) {
        console.error(
          `[calendar/callback] first-connect photo import failed for org=${ctx.orgId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    return back("connected");
  } catch {
    return back("error");
  }
}

/** The Drive import's return trip: back to the app's home with `?import=` saying how it went. */
async function driveCallback(req: Request, state: NonNullable<ReturnType<typeof verifyState>>, base: string) {
  const back = (status: string) => NextResponse.redirect(`${base}/?import=${status}`);
  const url = new URL(req.url);
  if (url.searchParams.get("error")) return back("drive-denied");

  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.redirect(`${base}/signin`);

  const code = url.searchParams.get("code");
  if (!code || state.userId !== ctx.userId || state.provider !== "google") return back("drive-error");

  try {
    const tok = await exchangeCodeFor(state.provider, code);
    // The person may untick the Drive box on Google's screen: what was granted is what counts.
    if (!grantedFeatures("google", tok.grantedScopes).includes("driveImport")) return back("drive-denied");
    await upsertDriveConnection({
      userId: ctx.userId,
      orgId: ctx.orgId,
      googleEmail: tok.email || ctx.email,
      refreshToken: tok.refreshToken,
      accessToken: tok.accessToken,
      tokenExpiry: tok.tokenExpiry,
      grantedScopes: tok.grantedScopes,
    });
    return back("drive");
  } catch {
    return back("drive-error");
  }
}
