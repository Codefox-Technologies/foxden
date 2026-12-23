import { NextResponse } from "next/server";
import { env } from "@/lib/config/env";
import { engineHealth } from "@/lib/voice/inbound";
import { sql } from "@/lib/db/client";

export const dynamic = "force-dynamic";

/**
 * The updater's health gate. `/api/health` is Next's alone, so a crash-looping engine would pass it. This reports `version`
 * only when the engine runs the same commit, has reopened dispatch, has been up a minute and is still ticking.
 * An engine with no phone account passes only on an instance that has never carried a call: a deploy must not quietly leave
 * a working line without its account.
 */
/** The updater polls for 200 s, and Cape's rollback too, so this must stay well inside that. */
const ENGINE_SETTLE_SECONDS = 60;
/** The tick renews its lease every second; this much silence is a stopped tick. */
const ENGINE_TICK_FRESH_SECONDS = 5;

export async function GET() {
  const version = env().GIT_SHA || null;
  const refuse = (reason: string) => NextResponse.json({ ok: false, version: null, app: version, reason }, { status: 503 });
  if (!version) return refuse("app_version_unknown");
  let engine: Awaited<ReturnType<typeof engineHealth>>;
  try { engine = await engineHealth(); } catch { return refuse("engine_unreachable"); }
  if (engine.version !== version) return refuse("engine_version_mismatch");
  const unconfigured = engine.provider === "unconfigured";
  if (unconfigured) {
    let calls: { any: boolean } | undefined;
    try { [calls] = await sql<{ any: boolean }[]>`SELECT EXISTS (SELECT 1 FROM interactions) AS any`; } catch { return refuse("database_unreachable"); }
    if (calls?.any !== false) return refuse("provider_unconfigured");
  } else if (!engine.dispatchOpen) return refuse("engine_dispatch_closed");
  // One good answer is not a healthy engine: one that dies on its first real tick, or to the first AI decode, answered
  // once. Its executor lease says how long it has been up and whether its tick (which renews the lease every second) is
  // still running; a dead engine cannot answer for either.
  let lease: { settled: boolean; ticking: boolean } | undefined;
  try {
    [lease] = await sql<{ settled: boolean; ticking: boolean }[]>`SELECT
      started_at <= clock_timestamp() - make_interval(secs => ${ENGINE_SETTLE_SECONDS}) AS settled,
      heartbeat_at >= clock_timestamp() - make_interval(secs => ${ENGINE_TICK_FRESH_SECONDS}) AS ticking
      FROM executor_leases WHERE epoch = ${engine.executorEpoch} AND state = 'active'`;
  } catch { return refuse("database_unreachable"); }
  if (!lease?.ticking) return refuse("engine_not_ticking");
  if (!lease.settled) return refuse("engine_settling");
  return NextResponse.json({ ok: true, version, ...(unconfigured ? { provider: "unconfigured" } : {}) });
}
