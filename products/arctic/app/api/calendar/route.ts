import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { publish } from "@/lib/live";
import { reconnectUrlOf } from "@/lib/calendar-handlers";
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

export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const conn = await getCalendarConnection(ctx.userId);
  const providers = configuredProviders();
  return NextResponse.json({
    oauthConfigured: Object.values(providers).some(Boolean),
    connected: !!conn,
    // `provider` is null exactly when `connected` is false.
    provider: conn?.provider ?? null,
    // Provisioned by the org calendar (lib/calendar-org.ts), so the panel offers "Turn off", not tokens.
    managed: conn ? isOrgCalendar(conn) : false,
    providers,
    googleEmail: conn?.googleEmail ?? null,
    autoJoinRule: conn?.autoJoinRule ?? "none",
    // `null` means this person was never asked, which reads as "nobody but me" and puts the one-time prompt on
    // screen. Answering "none" stores "none".
    autoShareRule: conn?.autoShareRule ?? null,
    authConfigured: authConfigured(),
    lastSyncedAt: conn?.lastSyncedAt ?? null,
    // The provider refused this connection and sync has stopped asking.
    needsReconnect: !!conn?.needsReconnectAt,
    // The connection stands, but nothing has been read through it for an hour.
    unreadSince:
      conn?.lastSyncedAt && !conn.needsReconnectAt && Date.now() - Date.parse(conn.lastSyncedAt) > 3_600_000 ? conn.lastSyncedAt : null,
    reconnectUrl: conn?.needsReconnectAt ? reconnectUrlOf(conn) : null,
    grantedScopes: conn?.grantedScopes ?? [],
  });
}

/**
 * Exactly one rule per request: each picker holds its own copy of the status, so a body with both would let
 * one's stale value overwrite the other's fresh one.
 */
export async function PATCH(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body: Record<string, unknown> = {};
  try {
    const parsed = await req.json();
    if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
  } catch {
    /* No body: the "exactly one" 400 below answers. */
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
    publish(ctx.orgId, { topic: "calendar" });
    return NextResponse.json({ ok: true, autoJoinRule });
  }
  const autoShareRule = body.autoShareRule as AutoShareRule;
  await setCalendarAutoShareRule(ctx.userId, autoShareRule);
  publish(ctx.orgId, { topic: "calendar" });
  return NextResponse.json({ ok: true, autoShareRule });
}
