import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { signState } from "@/lib/calendar";
import { buildConsentUrlFor, providerConfigured } from "@/lib/calendar-provider";
import { orgCalendarEnabled, provisionOrgCalendar } from "@/lib/calendar-org";
import { appBaseUrl } from "@/lib/calendar";
import { hasBookingScope } from "@/lib/calendar-booking";
import { hasPhotoScope } from "@/lib/people-images";
import { getCalendarConnection } from "@/lib/db";
import { CALENDAR_PROVIDER_META, CALENDAR_PROVIDERS, type OAuthCalendarProvider } from "@/lib/types";

export const dynamic = "force-dynamic";

/**
 * Kick off the calendar OAuth consent flow for the signed-in user.
 *
 * `?provider=` picks the identity provider and defaults to `google`, so every
 * link that predates Microsoft support keeps meaning what it meant. An
 * unrecognised value is a 400 rather than a silent fall back to Google: the
 * caller asked for something this build does not have, and sending them
 * through the wrong consent screen would connect the wrong account. The chosen
 * provider then travels to the callback inside the signed state, never as a
 * query parameter (see `signState`).
 *
 * Calendar connection requests calendar access only. The separate teammate
 * photos action opts into the directory with `?extras=directory` (Google's
 * People scopes, Microsoft's `User.ReadBasic.All`). Missing or unknown extras
 * never widen access.
 * Existing provider grants can still appear in Google's consent screen; this
 * route does not revoke permissions the person previously granted.
 *
 * `?extras=booking` adds the one write scope, for a person turning booking
 * links on (lib/booking.ts); it skips the org calendar, whose app-only grant
 * cannot write. A person who already granted it is asked for it again on any
 * reconnect with the same provider, because Entra grants exactly what a flow
 * asks for: a plain reconnect would otherwise quietly switch their links off.
 */
export async function GET(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const params = new URL(req.url).searchParams;
  const raw = params.get("provider") ?? "google";
  if (!(CALENDAR_PROVIDERS as readonly string[]).includes(raw)) {
    // Not echoed back: the value came from the query string, and there is
    // nothing an operator learns from it that the 400 does not already say.
    return NextResponse.json({ error: "Unknown calendar provider" }, { status: 400 });
  }
  const provider = raw as OAuthCalendarProvider;
  if (!providerConfigured(provider)) {
    return NextResponse.json(
      { error: `${CALENDAR_PROVIDER_META[provider].label} OAuth is not configured` },
      { status: 400 },
    );
  }

  const extras = params.get("extras");
  const wantsBooking = extras === "booking";
  const existing = await getCalendarConnection(ctx.userId);
  // From the scopes alone: a connection that has lapsed is exactly the one being reconnected.
  const booking = wantsBooking || (existing?.provider === provider && hasBookingScope(existing));

  // With the org calendar on, the tenant already consented for everyone:
  // connect (or turn back on after turning it off) is one click, no consent
  // screen. A mailbox the app cannot read falls through to the person's own
  // consent, which is what a guest or an out-of-policy address needs.
  // Never for somebody whose links depend on the write scope: the org calendar's grant cannot write,
  // nor for the photos action, which needs the person's own directory consent.
  // Entra grants exactly what a flow asks for, so a Microsoft reconnect asks
  // again for the directory a person already granted, as for booking.
  const includeDirectory =
    extras === "directory" || (provider === "microsoft" && existing?.provider === provider && hasPhotoScope(existing));
  if (
    !booking &&
    !includeDirectory &&
    provider === "microsoft" &&
    orgCalendarEnabled() &&
    (await provisionOrgCalendar({ id: ctx.userId, orgId: ctx.orgId, email: ctx.email }))
  ) {
    return NextResponse.redirect(`${appBaseUrl()}/?calendar=connected`);
  }

  return NextResponse.redirect(
    buildConsentUrlFor(provider, signState(ctx.userId, provider, wantsBooking ? "booking" : undefined), {
      includeDirectory,
      booking,
    }),
  );
}
