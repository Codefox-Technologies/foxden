import { agentRef, consoleUser, readJson, refused, unavailable } from "@/lib/agent/api";
import { consultAction } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const ACTIONS = { complete: "complete", conference: "conference", cancel: "cancel", take: "take" } as const;

/**
 * Stage 5c: the consult's originator's three keys — `complete` (Hand over: her leg ends, the caller goes to the
 * colleague), `conference` (Three-way: the caller is unheld, three talk) and `cancel` (Back to caller: the
 * colleague's side ends, the caller is unheld with her) — and the colleague's `take` (ruling I1, review 5c: while the
 * owner's line is down, Take the caller — she owns the call, the caller is unheld with her). One engine decision each;
 * the user comes from the session.
 *   200 { ok: true }
 *   409 { code: "not_your_consult" | "not_connected" | "consult_closed" } | the session's own codes
 *   404 an unknown action
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string; action: string }> }) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const { id, action } = await ctx.params;
  if (!Object.hasOwn(ACTIONS, action)) return Response.json({ code: "not_found" }, { status: 404, headers: { "cache-control": "no-store" } });
  if (!/^csl_[A-Za-z0-9]{16}$/.test(id)) return Response.json({ code: "invalid_request" }, { status: 400, headers: { "cache-control": "no-store" } });
  const input = await readJson(req, agentRef);
  if (input instanceof Response) return input;
  let reply;
  try { reply = await consultAction({ userId: user.id, ...input, consultId: id, action: ACTIONS[action as keyof typeof ACTIONS] }); } catch (error) { return unavailable(error); }
  if (reply.status === "refused") return refused(user.id, input, reply.reason);
  return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
}
