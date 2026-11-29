import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { publish } from "@/lib/live";
import { configuredProviders, isOrgCalendar } from "@/lib/calendar-provider";
import {
  getCalendarConnection,
  setCalendarAutoJoinRule,
  setCalendarAutoShareRule,
} from "@/lib/db";
import { authConfigured } from "@/lib/tenancy";
import {
  AUTO_JOIN_RULES,
  AUTO_SHARE_RULES,
  type AutoJoinRule,
  type AutoShareRule,
} from "@/lib/types";

export const dynamic = "force-dynamic";

/** Current user's calendar connection status. */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const conn = await getCalendarConnection(ctx.userId);
  const providers = configuredProviders();
  return NextResponse.json({
    // Now "at least one provider is configured" rather than "Google is". Every
    // client gate on this boolean asks the same question it always asked — can
    // this deployment offer a connection at all — so a Microsoft-only install
    // gets the connect CTA instead of the "not configured" panel, with no
    // client change.
    oauthConfigured: Object.values(providers).some(Boolean),
    connected: !!conn,
    // Which provider this user is connected THROUGH, and which ones this
    // deployment can offer. `provider` is null exactly when `connected` is
    // false; `providers` is a complete record so the connect screen can render
    // one row per provider without knowing the set.
    provider: conn?.provider ?? null,
    // Provisioned by the org calendar (lib/calendar-org.ts) rather than
    // connected by this person, so the panel offers "Turn off", not tokens.
    managed: conn ? isOrgCalendar(conn) : false,
    providers,
    googleEmail: conn?.googleEmail ?? null,
    autoJoinRule: conn?.autoJoinRule ?? "none",
    // `null` is a real answer-state, not a missing value: it means this user
    // has never been asked who their imported meetings are visible to, which
    // reads as "nobody but me" and is what puts the one-time prompt on screen.
    // Answering "none" stores "none" and the prompt never comes back.
    autoShareRule: conn?.autoShareRule ?? null,
    // Rides along on this existing on-mount fetch (no extra round trip) so
    // every client surface gates on one server-supplied boolean instead of
    // inferring single-tenant mode from an empty client session.
    authConfigured: authConfigured(),
    lastSyncedAt: conn?.lastSyncedAt ?? null,
    // The provider refused this connection and sync has stopped asking; for a
    // calendar link the panel asks for a fresh one in place.
    needsReconnect: !!conn?.needsReconnectAt,
    grantedScopes: conn?.grantedScopes ?? [],
  });
}

/**
 * Set one of the current user's connection-level rules: `autoJoinRule` (which
 * calendar meetings the bot joins) or `autoShareRule` (who imported meetings
 * are visible to). Exactly one per request — the two pickers each hold their
 * own local copy of the status, so a body carrying both would let one picker's
 * stale value overwrite the other's fresh one.
 */
export async function PATCH(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body: Record<string, unknown> = {};
  try {
    const parsed = await req.json();
    if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
  } catch {
    /* no body — falls through to the "exactly one" 400 below */
  }
  const setsJoin = body.autoJoinRule !== undefined;
  const setsShare = body.autoShareRule !== undefined;
  if (setsJoin === setsShare) {
    return NextResponse.json(
      { error: "Send exactly one of: autoJoinRule, autoShareRule" },
      { status: 400 }
    );
  }
  if (
    setsJoin &&
    (typeof body.autoJoinRule !== "string" ||
      !(AUTO_JOIN_RULES as readonly string[]).includes(body.autoJoinRule))
  ) {
    return NextResponse.json(
      { error: `autoJoinRule must be one of: ${AUTO_JOIN_RULES.join(", ")}` },
      { status: 400 }
    );
  }
  if (
    setsShare &&
    (typeof body.autoShareRule !== "string" ||
      !(AUTO_SHARE_RULES as readonly string[]).includes(body.autoShareRule))
  ) {
    return NextResponse.json(
      { error: `autoShareRule must be one of: ${AUTO_SHARE_RULES.join(", ")}` },
      { status: 400 }
    );
  }
  const conn = await getCalendarConnection(ctx.userId);
  if (!conn) return NextResponse.json({ error: "Calendar not connected" }, { status: 400 });
  if (setsJoin) {
    const autoJoinRule = body.autoJoinRule as AutoJoinRule;
    await setCalendarAutoJoinRule(ctx.userId, autoJoinRule);
    // The rule governs which meetings a bot auto-joins; push so this user's other
    // tabs (and the calendar badges keyed on the rule) reflect it live.
    publish(ctx.orgId, { topic: "calendar" });
    return NextResponse.json({ ok: true, autoJoinRule });
  }
  const autoShareRule = body.autoShareRule as AutoShareRule;
  await setCalendarAutoShareRule(ctx.userId, autoShareRule);
  // Same push: the prompt that asks this question disappears the moment the
  // column stops being null, and other tabs are still showing it.
  publish(ctx.orgId, { topic: "calendar" });
  return NextResponse.json({ ok: true, autoShareRule });
}
