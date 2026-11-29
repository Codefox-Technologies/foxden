import { z } from "zod/v3";
import { agentRef, consoleUser, dialRefusalBody, readJson, refused, unavailable } from "@/lib/agent/api";
import { callLead } from "@/lib/voice/inbound";
import { displayCallerNumber } from "@/lib/calls/display";
import { beforeLeadDial } from "@/lib/fennec/lookup";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };
const body = agentRef.extend({ numberId: z.string().regex(/^lnm_[A-Za-z0-9]{16}$/) }).strict();

/**
 * `POST /api/leads/[id]/call` (plan 03 P6): **Call** on the Preview card. One engine decision holds the lead (hers,
 * on a ready list, the number one of its active numbers) and makes the dial pad's dial with `source: 'list'` — the
 * lawful-call admission included, the list's kind of call and the lead's evidence on every row. The console then joins
 * with the token exactly as on the dial pad. The user comes from the session, never the body.
 *   200 { status: "dialling", interactionId, joinToken, expiresAt, to, line }
 *   409 { code: "not_yours" | "list_not_ready" | "number_inactive" } | the dial's own refusals (`admission_refused` + rule …)
 *   404 { code: "not_found" }
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  if (!/^led_[A-Za-z0-9]{16}$/.test(id)) return Response.json({ code: "invalid_request" }, { status: 400, headers: noStore });
  const input = await readJson(req, body);
  if (input instanceof Response) return input;
  // Review F4 C1 (D24): Fennec asked about the number first (800 ms at most) — a do-not-call there is in force here.
  await beforeLeadDial(id, input.numberId).catch(() => {});
  let reply;
  try { reply = await callLead({ userId: user.id, leadId: id, ...input }); } catch (error) { return unavailable(error); }
  if (reply.status === "refused") {
    if (reply.reason === "stale_session") return refused(user.id, input, reply.reason);
    if (reply.reason === "lead_not_found") return Response.json({ code: "not_found" }, { status: 404, headers: noStore });
    return Response.json(dialRefusalBody(user, reply.reason, "detail" in reply ? reply.detail : null), { status: 409, headers: noStore });
  }
  return Response.json({ status: "dialling", interactionId: reply.interactionId, joinToken: reply.joinToken, expiresAt: reply.expiresAt, to: reply.to,
    line: { label: reply.line.label, number: displayCallerNumber(reply.line.e164) } }, { headers: noStore });
}
