import { z } from "zod/v3";
import { json, requireRole } from "@/lib/admin/http";
import { QUALITY_MAX_DAYS, readCallQuality } from "@/lib/calls/quality-read";
import { db } from "@/lib/db/client";
import { soleTenantId } from "@/lib/worklist/query";

export const dynamic = "force-dynamic";

const query = z.object({ days: z.coerce.number().int().min(1).max(QUALITY_MAX_DAYS).default(14) });

/**
 * Anselm: how calls sounded, by phone provider: the agents' wrap-up ratings and what their browsers measured,
 * over the last `days` days (default 14, at most 90). A team lead's and a manager's, as the rest of Reports.
 *   GET ?days= → { days, providers: [{ driver, rated, averageScore, scores, issues, measured }] }
 */
export async function GET(req: Request) {
  const user = await requireRole(req, "lead");
  if (user instanceof Response) return user;
  const parsed = query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) return Response.json({ code: "invalid_request" }, { status: 400 });
  const tenantId = await soleTenantId();
  return json(tenantId ? await readCallQuality(db, tenantId, parsed.data.days) : { days: parsed.data.days, providers: [] });
}
