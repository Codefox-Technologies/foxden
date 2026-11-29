import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { validateCliToken } from "@/modules/device/service";
import { clientIp, rateLimiter } from "@/modules/device/rate-limit";
import { latestRelease, redeemInstallCode, ReleaseUnavailable } from "@/modules/cli-artifacts/service";
import { bearer } from "@/app/api/cli/whoami/route";

/**
 * `GET /api/cli/release` — which release is current.
 *
 * `install.sh` and `foxden self-update` both need to resolve a tag before they
 * can ask for bytes, and neither has a GitHub credential any more. Same two
 * credentials as the download route and the same refusal, because "what is the
 * newest version" is not something to answer for strangers either: it names
 * our release cadence and confirms the repository exists.
 *
 * A CLI token is checked first. An install code SPENDS one use here (see
 * the comment at the redemption below) — max_uses is sized for the lookup
 * plus the four asset downloads that follow it.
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
    // Redeem-and-refund would be a lie in the audit trail, so this route
    // deliberately checks the code the cheap way: it spends a use, because a
    // caller that asks for the tag is about to ask for four assets anyway and
    // max_uses is sized for exactly that sequence.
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
