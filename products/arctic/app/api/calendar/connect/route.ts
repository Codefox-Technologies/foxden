import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { signState } from "@/lib/calendar";
import { buildConsentUrlFor, providerConfigured } from "@/lib/calendar-provider";
import { orgCalendarEnabled, provisionOrgCalendar } from "@/lib/calendar-org";
import { appBaseUrl } from "@/lib/calendar";
import { hasBookingScope } from "@/lib/calendar-booking";
import { getCalendarConnection } from "@/lib/db";
import { CALENDAR_PROVIDER_META, CALENDAR_PROVIDERS, type OAuthCalendarProvider } from "@/lib/types";

export const dynamic = "force-dynamic";

/**
 * Unknown providers get a 400, never a fall back to Google: that would connect the wrong account. The provider
 * travels to the callback in the signed state (`signState`), never as a query parameter. Unknown extras never
 * widen access.
 * `?extras=booking` adds the one write scope. Somebody who already granted it is asked for it again on any
 * reconnect, because Entra grants exactly what a flow asks for: a plain reconnect would switch their links
 * off.
 */
export async function GET(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const params = new URL(req.url).searchParams;
  const raw = params.get("provider") ?? "google";
  if (!(CALENDAR_PROVIDERS as readonly string[]).includes(raw)) {
    // Not echoed back: the value came from the query string.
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

  // With the org calendar on, the tenant already consented, so connecting needs no consent screen. A mailbox the
  // app cannot read falls through to the person's own consent. Never for somebody whose links need the write
  // scope: the org calendar's grant cannot write.
  if (
    !booking &&
    provider === "microsoft" &&
    orgCalendarEnabled() &&
    (await provisionOrgCalendar({ id: ctx.userId, orgId: ctx.orgId, email: ctx.email }))
  ) {
    return NextResponse.redirect(`${appBaseUrl()}/?calendar=connected`);
  }

  return NextResponse.redirect(
    buildConsentUrlFor(provider, signState(ctx.userId, provider, wantsBooking ? "booking" : undefined), {
      booking,
    }),
  );
}
