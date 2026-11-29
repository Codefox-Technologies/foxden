import { consoleUser, unavailable } from "@/lib/agent/api";
import { markCallbackDone } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };

/**
 * `POST /api/callbacks/[id]/done` (plan 03 P5): **Mark done** without calling — its owner's for a personal callback,
 * anyone's for a team one, a lead's or admin's for any; never while its call is live. An engine decision.
 *   200 { ok: true } · 409 { code: "not_yours" | "closed" | "on_call" } · 404 { code: "not_found" }
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  if (!/^cbk_[A-Za-z0-9]{16}$/.test(id)) return Response.json({ code: "invalid_request" }, { status: 400, headers: noStore });
  let reply;
  try { reply = await markCallbackDone({ userId: user.id, callbackId: id }); } catch (error) { return unavailable(error); }
  if (reply.status === "refused") return Response.json({ code: reply.reason === "callback_not_found" ? "not_found" : reply.reason },
    { status: reply.reason === "callback_not_found" ? 404 : 409, headers: noStore });
  return Response.json({ ok: true }, { headers: noStore });
}
