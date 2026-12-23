import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { writeAudit } from "@/modules/audit/service";

/** The CLI branches on the codes, so they are the contract. Never cached. */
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
 * Refusals the route decides before the service is reached. The per-IP rate limit is the one refusal NOT
 * audited: a row per refused request is the write amplification the limiter stops.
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
