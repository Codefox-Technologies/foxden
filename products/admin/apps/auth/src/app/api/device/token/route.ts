import { NextResponse } from "next/server";
import { z } from "zod/v3";
import { db } from "@/db/client";
import { poll } from "@/modules/device/service";
import { clientIp, rateLimiter } from "@/modules/device/rate-limit";
import { boundedJson } from "@codefox/shared/http/body";

/**
 * RFC 8628 §3.4, the poll. The error words are the RFC's: `authorization_pending` and `slow_down` mean keep
 * going, `access_denied` and `expired_token` are terminal. Not folded into `/api/token`, which speaks PKCE:
 * one credential shape per door.
 */
export const dynamic = "force-dynamic";

/** Twice the poll interval's headroom per IP. The real pacing is `slow_down`, enforced against the row. */
const limiter = rateLimiter({ limit: 30, windowMs: 60_000 });

const requestSchema = z.object({
  device_code: z.string().min(1).max(512),
  /** Free text from a client: stored, never interpolated, never used as a key. */
  label: z.string().max(128).optional(),
});

export async function POST(request: Request) {
  if (limiter.limited(clientIp(request), Date.now())) {
    return NextResponse.json({ error: "slow_down" }, { status: 429 });
  }

  let body: unknown;
  try {
    body = await boundedJson(request, 16384);
  } catch {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  const result = await poll(db, parsed.data.device_code, parsed.data.label);

  switch (result.status) {
    case "pending":
      return NextResponse.json({ error: "authorization_pending" }, { status: 400 });
    case "slow_down":
      return NextResponse.json({ error: "slow_down" }, { status: 400 });
    case "denied":
      return NextResponse.json({ error: "access_denied" }, { status: 400 });
    case "expired":
      return NextResponse.json({ error: "expired_token" }, { status: 400 });
    case "issued":
      return NextResponse.json(
        {
          access_token: result.token,
          token_type: "Bearer",
          expires_in: Math.floor((result.expiresAt.getTime() - Date.now()) / 1000),
          identity: { id: result.identityId, email: result.email },
        },
        { headers: { "Cache-Control": "no-store" } },
      );
  }
}
