import { consoleUser } from "@/lib/agent/api";
import { logAccess } from "@/lib/admin/access-log";
import { callerHistory } from "@/lib/calls/caller-history";
import { callerPageVisible } from "@/lib/calls/query";
import { db } from "@/lib/db/client";

export const dynamic = "force-dynamic";

/**
 * Plan 02 P2: the caller page — every contact from the number behind call
 * `id` (up to 200, newest first), wherever call detail would show that call
 * or it is a worklist call (`callerPageVisible`).
 * The page is addressed by the call, so no phone number is ever in a URL (PD-8).
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  if (!/^int_[A-Za-z0-9]{16}$/.test(id)) return Response.json({ code: "invalid_request" }, { status: 400 });
  // Not yours and not found look the same: no probing for other people's calls.
  const history = await callerPageVisible(user, id) ? await callerHistory(user, id, { limit: 200, includeAnchor: true }) : null;
  if (!history) return Response.json({ code: "not_found" }, { status: 404, headers: { "cache-control": "no-store" } });
  await logAccess(db, { userId: user.id, action: "caller.history", subject: `call:${id}`, req, detail: { surface: "page" } });
  return Response.json(history, { headers: { "cache-control": "no-store" } });
}
