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
 * RFC 8628 §3.2, the start of `foxden login`. Unauthenticated because the CLI has no credential yet; the
 * pending row it gets back is worth nothing until a signed-in human approves it.
 */
export const dynamic = "force-dynamic";

/** Per IP: room for a retry loop, but nobody fills the table with pending rows. */
const limiter = rateLimiter({ limit: 10, windowMs: 60_000 });

export async function POST(request: Request) {
  if (limiter.limited(clientIp(request), Date.now())) {
    return NextResponse.json({ error: "slow_down" }, { status: 429 });
  }

  // Swept here because this is the one path that creates rows.
  await pruneExpiredDeviceCodes(db).catch(() => {});

  const auth = await startDeviceAuthorization(db);
  const origin = env().APP_ORIGIN.replace(/\/+$/, "");
  const displayCode = formatUserCode(auth.userCode);

  return NextResponse.json(
    {
      device_code: auth.deviceCode,
      user_code: displayCode,
      verification_uri: `${origin}/device`,
      // RFC 8628 §3.3.1. The code is still shown on its own, because terminals often mangle long URLs.
      verification_uri_complete: `${origin}/device?code=${encodeURIComponent(displayCode)}`,
      expires_in: Math.floor((auth.expiresAt.getTime() - Date.now()) / 1000),
      interval: POLL_INTERVAL_SECONDS,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
