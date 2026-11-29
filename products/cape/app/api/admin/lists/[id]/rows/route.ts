import { z } from "zod/v3";
import { json, PATH_ID, requireRole, theTenant } from "@/lib/admin/http";
import { logAccess } from "@/lib/admin/access-log";
import { db } from "@/lib/db/client";
import { reportRows } from "@/lib/lists/admin";

export const dynamic = "force-dynamic";

const query = z.object({ filter: z.enum(["all", "accepted", "rejected"]).default("all"),
  reason: z.enum(["missing_name", "invalid_number", "country_not_allowed", "not_za", "own_number", "duplicate", "suppressed", "no_basis"]).nullable().default(null),
  page: z.coerce.number().int().min(1).max(10_000).default(1) });

/** `GET /api/admin/lists/[id]/rows?filter=&reason=&page=` (plan 03 P6): the per-row report, 100 rows a page — names and numbers, so logged. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const { id } = await ctx.params;
  if (!PATH_ID.test(id)) return json({ code: "not_found" }, 404);
  const u = new URL(req.url);
  const q = query.safeParse({ filter: u.searchParams.get("filter") ?? undefined, reason: u.searchParams.get("reason") || null, page: u.searchParams.get("page") ?? undefined });
  if (!q.success) return json({ code: "invalid_request" }, 400);
  const page = await reportRows(tenantId, id, q.data);
  if (!page) return json({ code: "not_found" }, 404);
  await logAccess(db, { userId: user.id, action: "admin.list.report", subject: `list:${id}`, req, detail: { ...q.data } });
  return json(page);
}
