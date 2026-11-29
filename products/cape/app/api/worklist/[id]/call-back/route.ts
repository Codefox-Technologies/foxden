import { z } from "zod/v3";
import { agentRef, consoleUser, dialRefusalBody, readJson, refused, unavailable } from "@/lib/agent/api";
import { callBackCall } from "@/lib/voice/inbound";
import { displayCallerNumber } from "@/lib/calls/display";
import { beforeWorklistDial } from "@/lib/fennec/lookup";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };
const body = agentRef.extend({ fromNumberId: z.string().regex(/^num_[A-Za-z0-9_]{1,40}$/).nullable().optional() }).strict();

/**
 * `POST /api/worklist/[id]/call-back` (plan 03 P2): return a voicemail or missed call. One engine decision claims the
 * item and dials the caller's presented number (purpose `reply`, evidence `inbound-contact`); the console then joins
 * with the token exactly as on the dial pad. The user comes from the session, never the body.
 *   200 { status: "dialling", interactionId, joinToken, expiresAt, to, line }
 *   409 { code: "already_claimed", claimedBy } | { code: "withheld" | "item_done" } | the dial's own refusals
 *       (`outbound_off`, `outbound_unsupported`, `busy`, `admission_refused` / `bounds` with `detail`, `stale_session`)
 *   404 { code: "not_found" }
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  if (!/^wli_[A-Za-z0-9]{16}$/.test(id)) return Response.json({ code: "invalid_request" }, { status: 400, headers: noStore });
  const input = await readJson(req, body);
  if (input instanceof Response) return input;
  // Review F4 C1 (D24): Fennec asked about the caller's number first (800 ms at most) — a do-not-call there is in force here.
  await beforeWorklistDial(id).catch(() => {});
  let reply;
  try { reply = await callBackCall({ userId: user.id, itemId: id, ...input }); } catch (error) { return unavailable(error); }
  if (reply.status === "refused") {
    if (reply.reason === "stale_session") return refused(user.id, input, reply.reason);
    if (reply.reason === "item_not_found") return Response.json({ code: "not_found" }, { status: 404, headers: noStore });
    if (reply.reason === "already_claimed") return Response.json({ code: reply.reason, claimedBy: reply.detail ? { name: reply.detail } : null }, { status: 409, headers: noStore });
    return Response.json(dialRefusalBody(user, reply.reason, reply.detail), { status: 409, headers: noStore });
  }
  return Response.json({ status: "dialling", interactionId: reply.interactionId, joinToken: reply.joinToken, expiresAt: reply.expiresAt, to: reply.to,
    line: { label: reply.line.label, number: displayCallerNumber(reply.line.e164) } }, { headers: noStore });
}
