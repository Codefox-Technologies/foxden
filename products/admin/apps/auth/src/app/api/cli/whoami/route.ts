import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { validateCliToken } from "@/modules/device/service";

/**
 * Also the token's liveness check: `validateCliToken` reads the identity's and the org's status again on every
 * call, so a revoked or suspended operator gets a 401 here.
 */
export const dynamic = "force-dynamic";

/** The header and nothing else: a token in a query string would land in nginx's access log. */
export function bearer(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const [scheme, ...rest] = header.split(" ");
  if (scheme?.toLowerCase() !== "bearer") return null;
  const token = rest.join(" ").trim();
  return token || null;
}

export async function GET(request: Request) {
  const token = bearer(request);
  if (!token) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const identity = await validateCliToken(db, token);
  if (!identity) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  return NextResponse.json(
    {
      identity: { id: identity.identityId, email: identity.email, name: identity.name },
      org: { id: identity.orgId },
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
