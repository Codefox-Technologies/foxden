import { contentDisposition } from "@codefox/shared/files/serve.ts";
import { json, PATH_ID, requireRole, theTenant } from "@/lib/admin/http";
import { logAccess } from "@/lib/admin/access-log";
import { db } from "@/lib/db/client";
import { lists } from "@/lib/db/schema/lists";
import { and, eq } from "drizzle-orm";
import { rejectedCsv } from "@/lib/lists/admin";

export const dynamic = "force-dynamic";

/** A download of personal data, so it is logged. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const { id } = await ctx.params;
  if (!PATH_ID.test(id)) return json({ code: "not_found" }, 404);
  const [list] = await db.select({ name: lists.name }).from(lists).where(and(eq(lists.id, id), eq(lists.tenantId, tenantId)));
  if (!list) return json({ code: "not_found" }, 404);
  await logAccess(db, { userId: user.id, action: "admin.list.rejected_download", subject: `list:${id}`, req });
  const encoder = new TextEncoder(), rows = rejectedCsv(tenantId, id);
  const body = new ReadableStream<Uint8Array>({ async pull(c) { const next = await rows.next(); if (next.done) c.close(); else c.enqueue(encoder.encode(next.value)); } });
  const file = `${list.name.replace(/[^A-Za-z0-9 ._-]+/g, "").trim() || "list"} - rejected rows.csv`;
  return new Response(body, { headers: { "content-type": "text/csv; charset=utf-8", "cache-control": "no-store",
    "content-disposition": contentDisposition(file) } });
}
