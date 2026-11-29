import { NextResponse } from "next/server";
import { env } from "@/config/env";
import { db } from "@/db/client";
import {
  formatUserCode,
  POLL_INTERVAL_SECONDS,
  pruneExpiredDeviceCodes,
  startDeviceAuthorization,
} from "@/modules/device/service";
import { clientIp, rateLimiter } from "@/modules/device/rate-limit";

/**
 * `POST /api/device/code` — RFC 8628 §3.2, the start of `foxden login`.
 *
 * Unauthenticated by necessity: the caller is a CLI with no credential yet,
 * which is the entire point of the grant. What it gets back is worthless on
 * its own — a pending row that only a signed-in human can approve.
 */
export const dynamic = "force-dynamic";

/** Per-IP. Generous enough for a retry loop, tight enough that nobody fills
 * the table with pending rows for free. */
const limiter = rateLimiter({ limit: 10, windowMs: 60_000 });

export async function POST(request: Request) {
  if (limiter.limited(clientIp(request), Date.now())) {
    return NextResponse.json({ error: "slow_down" }, { status: 429 });
  }

  // Cheap and idempotent, on the one path that creates rows: the table is
  // short-lived by nature, so it gets swept where it grows.
  await pruneExpiredDeviceCodes(db).catch(() => {});

  const auth = await startDeviceAuthorization(db);
  const origin = env().APP_ORIGIN.replace(/\/+$/, "");
  const displayCode = formatUserCode(auth.userCode);

  return NextResponse.json(
    {
      device_code: auth.deviceCode,
      user_code: displayCode,
      verification_uri: `${origin}/device`,
      // RFC 8628 §3.3.1. The CLI prints this for a click; the code is still
      // shown separately, because a terminal that mangles long URLs is the
      // normal case and the typed path has to keep working.
      verification_uri_complete: `${origin}/device?code=${encodeURIComponent(displayCode)}`,
      expires_in: Math.floor((auth.expiresAt.getTime() - Date.now()) / 1000),
      interval: POLL_INTERVAL_SECONDS,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
