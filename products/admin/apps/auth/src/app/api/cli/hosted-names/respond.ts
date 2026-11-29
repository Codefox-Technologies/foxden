import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { writeAudit } from "@/modules/audit/service";

/**
 * The hosted-name routes' one refusal shape — `{ error, message }`, never
 * cached. The codes
 * are the contract; the CLI branches on them, and the message is one sentence
 * a person can act on.
 */
export const NO_STORE = { "Cache-Control": "no-store" } as const;

export function refuse(status: number, error: string, message: string): NextResponse {
  return NextResponse.json({ error, message }, { status, headers: NO_STORE });
}

export function notConfigured(): NextResponse {
  return refuse(503, "not_configured", "Codefox is not giving out hosted names from this server; use your own domain.");
}

export function rateLimited(): NextResponse {
  return refuse(429, "rate_limited", "Too many hosted-name requests from this address; try again in an hour.");
}

/**
 * A refusal the route decides before the service is reached (not configured,
 * an unreadable body). Same row as the service's own refusals; best-effort,
 * like `cli_artifact.refused`.
 *
 * The per-IP rate limit is the one refusal that is NOT audited, as on the
 * download and release routes: a row per refused request is exactly the
 * write amplification the limiter is there to stop.
 */
export async function auditRouteRefusal(step: string, entityId: string, ip: string, reason: string): Promise<void> {
  await writeAudit(db, {
    actorIdentityId: null,
    action: "hosted_name.refused",
    entityType: "hosted_name",
    entityId,
    after: { step, ip, reason },
  }).catch(() => {});
}
