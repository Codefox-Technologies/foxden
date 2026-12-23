import { and, isNull } from "drizzle-orm";
import { json, requireRole, theTenant } from "@/lib/admin/http";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { listCallbacks } from "@/lib/callbacks/query";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const lead = await requireRole(req, "lead");
  if (lead instanceof Response) return lead;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const { callbacks } = await listCallbacks(tenantId, { userId: lead.id, scope: "all" });
  const agents = await db.select({ userId: users.id, name: users.name }).from(users).where(and(isNull(users.deactivatedAt))).orderBy(users.name);
  return json({ callbacks, agents });
}
