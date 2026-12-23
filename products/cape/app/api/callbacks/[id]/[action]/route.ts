import { z } from "zod/v3";
import { consoleUser, readJson, unavailable } from "@/lib/agent/api";
import { markCallbackDone, rescheduleCallbackCall } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const newTime = z.object({ dueAt: z.string().datetime(), requested: z.boolean().optional() }).strict();

/**
 * A personal callback is its owner's to change, a team one anyone's, any a lead's or a manager's; never while its call
 * is live.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string; action: string }> }) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const { id, action } = await ctx.params;
  if (action !== "done" && action !== "reschedule") return json({ code: "not_found" }, 404);
  if (!/^cbk_[A-Za-z0-9]{16}$/.test(id)) return json({ code: "invalid_request" }, 400);
  const to = action === "reschedule" ? await readJson(req, newTime) : null;
  if (to instanceof Response) return to;
  let reply;
  try {
    reply = to ? await rescheduleCallbackCall({ userId: user.id, callbackId: id, dueAt: to.dueAt, requested: to.requested ?? false })
      : await markCallbackDone({ userId: user.id, callbackId: id });
  } catch (error) { return unavailable(error); }
  if (reply.status === "refused") return reply.reason === "callback_not_found" ? json({ code: "not_found" }, 404) : json({ code: reply.reason }, 409);
  return json({ ok: true, ...("dueAt" in reply ? { dueAt: reply.dueAt } : {}) });
}
