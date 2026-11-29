import { addDestination, destinationCreateIn, listDestinations, soleClient } from "@/lib/admin/destinations";
import { homeCountryOf } from "@/lib/admin/calling";
import { db } from "@/lib/db/client";
import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";

export const dynamic = "force-dynamic";

/** 0018: the external transfer allowlist. Admin-only; an agent reads it only through the transfer picker. */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  return json({ destinations: await listDestinations(tenantId), homeCountry: await homeCountryOf(db, tenantId) });
}

export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const clientId = await soleClient(tenantId);
  if (clientId === "ambiguous") return json({ code: "client_ambiguous" }, 409);
  const body = await readBody(req, destinationCreateIn(await homeCountryOf(db, tenantId)));
  if (body instanceof Response) return body;
  const result = await addDestination({ userId: user.id, req }, { tenantId, clientId }, body);
  if (result.status === "exists") return json({ code: "destination_exists" }, 409);
  if (result.status === "own_number") return json({ code: "own_number" }, 409);
  return json({ destination: result.destination }, 201);
}
