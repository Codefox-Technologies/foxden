import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { clientIp, rateLimiter } from "@/modules/device/rate-limit";
import { describeOutcome } from "@/modules/hosted-names/challenge";
import { hostedNamesPorts } from "@/modules/hosted-names/instance";
import { MAX_VERIFY_ATTEMPTS, verifyHostedName } from "@/modules/hosted-names/service";
import { auditRouteRefusal, NO_STORE, notConfigured, rateLimited, refuse } from "../../respond";

/**
 * `POST /api/cli/hosted-names/<id>/verify` — no body (contract §4).
 *
 * The service fetches the challenge from the claimed IPv4 itself and, on a
 * match, writes the records and answers the release secret — once; only its
 * SHA-256 is kept. The segment is named `ref` because Next allows one slug
 * name per position, and DELETE beside it takes a label there.
 */
export const dynamic = "force-dynamic";

/**
 * Per caller IP, on top of the five attempts each name carries. Every verify
 * is an outbound fetch to an address a stranger chose; thirty an hour covers
 * six names' worth of attempts from one machine.
 */
const limiter = rateLimiter({ limit: 30, windowMs: 60 * 60_000 });

export async function POST(request: Request, context: { params: Promise<{ ref: string }> }) {
  const ip = clientIp(request);
  if (limiter.limited(ip, Date.now())) return rateLimited();

  const { ref } = await context.params;
  const ports = hostedNamesPorts();
  if (!ports) {
    await auditRouteRefusal("verify", "-", ip, "not_configured");
    return notConfigured();
  }

  const result = await verifyHostedName(db, ports, { id: ref, callerIp: ip });
  if (result.ok) {
    return NextResponse.json(
      { label: result.label, fqdn: result.fqdn, ipv4: result.ipv4, releaseSecret: result.releaseSecret },
      { headers: NO_STORE },
    );
  }

  switch (result.error) {
    case "not_found":
      return refuse(404, "not_found", "No hosted name has that id.");
    case "not_pending":
      return refuse(409, "not_pending", "That name is already verified or released.");
    case "expired":
      return refuse(410, "expired", "The challenge expired before it was verified; ask for a new name.");
    case "challenge_failed":
      return refuse(422, "challenge_failed", describeOutcome(result.outcome, result.ipv4));
    case "rate_limited":
      return refuse(
        429,
        "rate_limited",
        `That name has used all ${MAX_VERIFY_ATTEMPTS} verification attempts; ask for a new name.`,
      );
    case "dns_failed":
      return refuse(502, "dns_failed", "The name could not be written to DNS; it is still pending, so verify again.");
  }
}
