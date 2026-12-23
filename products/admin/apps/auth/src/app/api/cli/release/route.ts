import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { validateCliToken } from "@/modules/device/service";
import { clientIp, rateLimiter } from "@/modules/device/rate-limit";
import { latestRelease, redeemInstallCode, ReleaseUnavailable } from "@/modules/cli-artifacts/service";
import { bearer } from "@/app/api/cli/whoami/route";

/**
 * Same credentials and same refusal as the download route: the newest version names our release cadence. An
 * install code SPENDS one use here; max_uses is sized for this lookup and the four downloads after it.
 */
export const dynamic = "force-dynamic";

const limiter = rateLimiter({ limit: 60, windowMs: 60 * 60_000 });

export async function GET(request: Request) {
  const ip = clientIp(request);
  if (limiter.limited(ip, Date.now())) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": "60" } });
  }

  const token = bearer(request);
  const code = request.headers.get("x-foxden-install-code")?.trim();

  let authorized = false;
  if (token) {
    authorized = (await validateCliToken(db, token)) !== null;
  } else if (code) {
    authorized = (await redeemInstallCode(db, code, ip)) !== null;
  }

  if (!authorized) {
    return NextResponse.json(
      { error: "unauthorized", message: "A foxden install code or a signed-in CLI token is required." },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const release = await latestRelease();
    return NextResponse.json(release, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof ReleaseUnavailable) {
      return NextResponse.json(
        { error: "release_unavailable", message: error.message },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }
    throw error;
  }
}
