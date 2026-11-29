import { NextResponse } from "next/server";
import { env } from "@/lib/config/env";
import { engineHealth } from "@/lib/voice/inbound";
import { sql } from "@/lib/db/client";

export const dynamic = "force-dynamic";

/**
 * Stage 11 P1d: the updater's health gate (and the manifest's). `/api/healthz` is Next's alone, so a new engine that
 * crash-loops left it reporting the new `version` and the deploy counted as a success. This reports `version` only
 * when the engine, asked over its loopback RPC, runs the same commit and has reopened dispatch after its takeover;
 * otherwise `version: null` with a 503 and the reason. Review F2 I2: and only once that engine has been up a minute and
 * its tick is still running. `/api/healthz` stays what people and `foxden status` read.
 *
 * Review F2 I7 (a): an engine with no phone account yet (`lib/engine/unconfigured.ts`) runs with dispatch closed and
 * says so. That passes only on an instance that has never carried a call — the very first rollout, whose account is
 * saved in Settings → Provider once the app is up (D38), so there is no phone line to lose — as `provider: "unconfigured"`
 * beside the commit. Anywhere else it is `provider_unconfigured`, a 503: a deploy must not quietly leave a working
 * line without its account.
 */
/** Review F2 I2: up this long before an update counts (the updater polls for 200 s; Cape's rollback for 200 s too). */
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
  // Review F2 I2: one good answer is not a healthy engine — one that dies on its first real tick, or to the first AI
  // decode, answered once. Its executor lease says how long it has been up and whether its tick (which renews the
  // lease every second) is still running; a dead engine cannot answer for either.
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
