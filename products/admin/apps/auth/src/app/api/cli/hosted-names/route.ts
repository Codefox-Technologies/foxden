import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { clientIp, rateLimiter } from "@/modules/device/rate-limit";
import { hostedNamesPorts } from "@/modules/hosted-names/instance";
import { claimHostedName } from "@/modules/hosted-names/service";
import { auditRouteRefusal, NO_STORE, notConfigured, rateLimited, refuse } from "./respond";

/**
 * Asks for a hosted name. Unauthenticated on purpose: a name is tied to proven control of the IPv4 (the verify
 * route), not to an account. In place of authentication: shape checks, reserved words, the public-unicast
 * rule, a per-IP limit and a weekly cap on the whole service.
 */
export const dynamic = "force-dynamic";

/** Per caller IP: several rents' worth from one office, and nowhere near enough to farm names. */
const limiter = rateLimiter({ limit: 10, windowMs: 60 * 60_000 });

/**
 * `foxden init` offers a free address only when `giving` is true. It says nothing about this week's cap: a
 * claim past it is refused with `capacity`.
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
