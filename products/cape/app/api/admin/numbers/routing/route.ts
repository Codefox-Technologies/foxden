import { and, eq, max } from "drizzle-orm";
import { z } from "zod/v3";
import { json, PATH_ID, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { numberPage, routeNumber } from "@/lib/admin/number-routes";
import { db } from "@/lib/db/client";
import { interactions } from "@/lib/db/schema/engine";
import { PHONE } from "@/lib/place-names";

export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const [page, calls] = await Promise.all([numberPage(tenantId),
    db.select({ id: interactions.numberId, at: max(interactions.startedAt) }).from(interactions)
      .where(and(eq(interactions.tenantId, tenantId), eq(interactions.direction, "inbound"))).groupBy(interactions.numberId)]);
  return json({ ...page, lastIncoming: Object.fromEntries(calls.filter(c => c.id).map(c => [c.id, c.at])) });
}

const change = z.object({ id: z.string().regex(PATH_ID), destinationId: z.string().regex(PATH_ID).nullable() }).strict();

export async function PATCH(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const body = await readBody(req, change);
  if (body instanceof Response) return body;
  const { id, destinationId } = body;
  const result = await routeNumber(tenantId, id, destinationId, { userId: user.id, req });
  if (result === "changed") return json({ code: "routing_changed", message: "Check the line and its destination again." }, 409);
  if (result === "studio") return json({ code: "studio_unavailable",
    message: "Twilio refused access. Check Studio flow and phone number permissions before trying again." }, 403);
  if (result !== "ok") return json({ code: "routing_unverified",
    message: `${PHONE} couldn’t confirm the call settings with the provider. Refresh to check them.` }, 502);
  return json({ id, destinationId });
}
