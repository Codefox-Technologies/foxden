import { consoleUser } from "@/lib/agent/api";
import { logAccess } from "@/lib/admin/access-log";
import { callDetail } from "@/lib/calls/query";
import { db } from "@/lib/db/client";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  if (!/^int_[A-Za-z0-9]{16}$/.test(id)) return Response.json({ code: "invalid_request" }, { status: 400 });
  const detail = await callDetail(user, id);
  // Not yours and not found look the same: no probing for other people's calls.
  if (!detail) return Response.json({ code: "not_found" }, { status: 404 });
  // M0.5 access logging: every call-detail view.
  await logAccess(db, { userId: user.id, action: "call.view", subject: `call:${id}`, req });
  return Response.json(detail, { headers: { "cache-control": "no-store" } });
}
