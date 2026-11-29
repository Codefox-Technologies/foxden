import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { bearer } from "@/app/api/cli/whoami/route";
import { clientIp, rateLimiter } from "@/modules/device/rate-limit";
import { hostedNamesPorts } from "@/modules/hosted-names/instance";
import { releaseHostedNameWithSecret } from "@/modules/hosted-names/service";
import { auditRouteRefusal, NO_STORE, notConfigured, rateLimited, refuse } from "../respond";

/**
 * `DELETE /api/cli/hosted-names/<label>` with `Authorization: Bearer
 * <releaseSecret>` — give the name back (contract §4). `foxden cloud destroy`
 * calls it after the server is gone.
 *
 * A wrong secret and an unknown label are the same 401, so this is no oracle
 * for which names exist; the audit row says which it was. Already released
 * with the right secret is 200, so a client that lost the first answer can
 * retry. The secret is read from the header only — never a query string,
 * where it would land in nginx's access log.
 */
export const dynamic = "force-dynamic";

/**
 * Per caller IP. Not in the contract's list for this route: every other
 * unauthenticated route here is limited, and without it each request is an
 * unbounded database read and audit write. One destroy releases one name, so
 * sixty an hour is never met by a real client.
 */
const limiter = rateLimiter({ limit: 60, windowMs: 60 * 60_000 });

export async function DELETE(request: Request, context: { params: Promise<{ ref: string }> }) {
  const ip = clientIp(request);
  if (limiter.limited(ip, Date.now())) return rateLimited();

  const { ref } = await context.params;
  const ports = hostedNamesPorts();
  if (!ports) {
    await auditRouteRefusal("release", "-", ip, "not_configured");
    return notConfigured();
  }

  const result = await releaseHostedNameWithSecret(db, ports, { label: ref, secret: bearer(request), callerIp: ip });
  if (result.ok) return NextResponse.json({ released: true }, { headers: NO_STORE });

  switch (result.error) {
    case "unauthorized":
      return refuse(401, "unauthorized", "That label and release secret do not match a hosted name.");
    case "dns_failed":
      return refuse(502, "dns_failed", "The name could not be removed from DNS; it is still live, so try again.");
  }
}
