import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { clientIp, rateLimiter } from "@/modules/device/rate-limit";
import { hostedNamesPorts } from "@/modules/hosted-names/instance";
import { claimHostedName } from "@/modules/hosted-names/service";
import { auditRouteRefusal, NO_STORE, notConfigured, rateLimited, refuse } from "./respond";

/**
 * `POST /api/cli/hosted-names` — ask for `<name>-<4 letters>.hosted.codefox.ai`
 * for a server `foxden cloud` just rented (contract §4).
 *
 * Unauthenticated on purpose: the renter is usually a stranger to Codefox,
 * and a name is tied to proven control of the IPv4 (the verify route), not to
 * an account. What stands in for authentication here is the shape checks, the
 * reserved words, the public-unicast rule, a per-IP limit and a weekly cap on
 * the whole service.
 */
export const dynamic = "force-dynamic";

/**
 * Per caller IP. One rent asks once, and re-running `foxden cloud create`
 * retries just the address — ten an hour is several rents' worth from one
 * office, and nowhere near enough to farm names.
 */
const limiter = rateLimiter({ limit: 10, windowMs: 60 * 60_000 });

/**
 * `GET /api/cli/hosted-names`: whether this server gives out hosted names at
 * all, as `{ giving }`. `foxden init` asks before it offers "a free address"
 * and offers it only on `true` (FL-51), so an outside install, whose Admin has
 * no DNS writer, never offers what it cannot give. It says nothing about this
 * week's cap: a claim past it is refused with `capacity`, which names the way on.
 * Reads the config only, so it needs no limiter.
 */
export function GET() {
  return NextResponse.json({ giving: hostedNamesPorts() !== null }, { headers: NO_STORE });
}

export async function POST(request: Request) {
  const ip = clientIp(request);
  if (limiter.limited(ip, Date.now())) return rateLimited();

  const ports = hostedNamesPorts();
  if (!ports) {
    await auditRouteRefusal("claim", "-", ip, "not_configured");
    return notConfigured();
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    await auditRouteRefusal("claim", "invalid", ip, "body");
    return refuse(400, "bad_request", 'The body must be JSON with a "name" and an "ipv4".');
  }
  const { name, ipv4 } = body as Record<string, unknown>;

  const result = await claimHostedName(db, ports, { name, ipv4, callerIp: ip });
  if (result.ok) {
    return NextResponse.json(
      {
        id: result.id,
        label: result.label,
        fqdn: result.fqdn,
        challenge: result.challenge,
        expiresAt: result.expiresAt.toISOString(),
      },
      { status: 201, headers: NO_STORE },
    );
  }

  switch (result.error) {
    case "bad_request":
      return refuse(
        400,
        "bad_request",
        result.reason === "reserved_word"
          ? "That server name contains a reserved word; rename the server or use your own domain."
          : result.reason === "name"
            ? "The server name must be 3 to 28 lowercase letters, digits and single hyphens, starting with a letter."
            : "The IPv4 address must be four decimal numbers from 0 to 255, separated by dots, without leading zeros.",
      );
    case "ip_not_public":
      return refuse(422, "ip_not_public", "That address is not a public unicast IPv4 address, so no name can point at it.");
    case "capacity":
      return refuse(503, "capacity", "Codefox has given out all its hosted names for this week; use your own domain.");
  }
}
