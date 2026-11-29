import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { bearer } from "@/app/api/cli/whoami/route";
import { clientIp, rateLimiter } from "@/modules/device/rate-limit";
import { hostedNamesPorts } from "@/modules/hosted-names/instance";
import { renewHostedName } from "@/modules/hosted-names/service";
import { auditRouteRefusal, NO_STORE, notConfigured, rateLimited, refuse } from "../../respond";

/**
 * `POST /api/cli/hosted-names/<label>/renew` with `Authorization: Bearer
 * <releaseSecret>` — the box keeps its name for another lease (contract §4,
 * §5). A timer on the box calls it every six hours; nothing on the box waits
 * on the answer, so an outage here costs a name only once a whole lease has
 * gone by without one renewal getting through.
 *
 * Same credential and same refusals as DELETE: a wrong secret and an unknown
 * label are one 401. `410 expired` and `410 released` are final — a name
 * whose lease ran out is never revived, which is what keeps renewal and the
 * sweep from racing.
 */
export const dynamic = "force-dynamic";

/** Per caller IP. One box renews four times a day; sixty an hour is never met by one. */
const limiter = rateLimiter({ limit: 60, windowMs: 60 * 60_000 });

export async function POST(request: Request, context: { params: Promise<{ ref: string }> }) {
  const ip = clientIp(request);
  if (limiter.limited(ip, Date.now())) return rateLimited();

  const { ref } = await context.params;
  const ports = hostedNamesPorts();
  if (!ports) {
    await auditRouteRefusal("renew", "-", ip, "not_configured");
    return notConfigured();
  }

  const result = await renewHostedName(db, ports, { label: ref, secret: bearer(request), callerIp: ip });
  if (result.ok) return NextResponse.json({ leaseExpiresAt: result.leaseExpiresAt.toISOString() }, { headers: NO_STORE });

  switch (result.error) {
    case "unauthorized":
      return refuse(401, "unauthorized", "That label and release secret do not match a hosted name.");
    case "expired":
      return refuse(410, "expired", "This name's lease ran out before it was renewed; ask for a new address.");
    case "released":
      return refuse(410, "released", "This name was released; ask for a new address.");
  }
}
