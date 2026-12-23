import { NextResponse } from "next/server";
import type { SessionCtx } from "./auth";
import { configuredProviders } from "./calendar-provider";
import { CalendarNeedsReconnectError } from "./calendar-shared";
import { getCalendarConnection } from "./db";
import { syncOneConnection } from "./sync";

export function reconnectUrlOf(conn: { provider?: string | null }): string {
  if (conn.provider === "ics") return "/settings/calendar";
  return conn.provider === "microsoft" ? "/api/calendar/connect?provider=microsoft" : "/api/calendar/connect";
}

/**
 * Always JSON, never a redirect: disconnected, or refused by the provider, answers `{ needsAuth, connectUrl
 * }`. Any other failed read is a 502.
 */
export async function syncCalendarNowRoute(ctx: SessionCtx): Promise<Response> {
  const conn = await getCalendarConnection(ctx.userId);
  if (!conn) {
    // No provider is stored, so this targets what the deployment configured: a bare `/connect` means Google, and
    // would answer 400 on a Microsoft-only install.
    const providers = configuredProviders();
    return NextResponse.json({
      ok: false,
      needsAuth: true,
      connectUrl:
        !providers.google && providers.microsoft
          ? "/api/calendar/connect?provider=microsoft"
          : "/api/calendar/connect",
    });
  }

  const startedAt = Date.now();
  let calendar: {
    created: number;
    updated: number;
    cancelled: number;
    dispatched: number;
    errors: number;
  } = { created: 0, updated: 0, cancelled: 0, dispatched: 0, errors: 0 };

  try {
    const result = await syncOneConnection(conn);
    calendar = {
      created: result.created,
      updated: result.updated,
      cancelled: result.cancelled,
      dispatched: result.dispatched,
      errors: result.errors.length,
    };
  } catch (err) {
    if (err instanceof CalendarNeedsReconnectError) {
      return NextResponse.json({ ok: false, needsAuth: true, connectUrl: reconnectUrlOf(conn) });
    }
    console.error(
      `[sync-now] calendar failed org=${ctx.orgId} err=${err instanceof Error ? err.name : "unknown"}`
    );
    return NextResponse.json({ error: "Your calendar did not answer. Arctic tries again every minute." }, { status: 502 });
  }

  return NextResponse.json({
    ok: true,
    calendar,
    syncedAt: new Date(startedAt).toISOString(),
  });
}
