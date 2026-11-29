import { z } from "zod/v3";
import { agentRef, consoleUser, readJson, refused, unavailable } from "@/lib/agent/api";
import { displayCallerNumber } from "@/lib/calls/display";
import { powerNext } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };
const body = agentRef.extend({ dial: z.boolean().optional() }).strict();

/**
 * `POST /api/agent/power/next` (plan 07 P3). `{ dial: false }` when the countdown starts: Cape takes her next lead on the
 * run's campaign and names it (`ready`; the Preview card shows it). Then (`dial` omitted or true) when it runs out or she
 * presses Call now: that lead — or, refused for a reason about the person, the next — is dialled, in one engine decision
 * (`nextPowerCall`): the lawful-call admission, the caps and the ledger exactly as for Call on the Preview card. The
 * console then joins with the token, as there.
 *   200 { status: "ready", lead: { id, name }, power } | { status: "dialling", interactionId, joinToken, expiresAt, to, line, power }
 *   200 { status: "refused", code: PowerRefusal, detail?, power } — an answer, not an error (the countdown asks between
 *       every call, and "her last call is still closing" or "nobody left to call" is routine): on_call, wrapup_owed,
 *       offer_ringing and not_running leave the run as it was; the rest paused it (or, session_gone, stopped it)
 *   409 stale_session / forced_offline, as every console route
 */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const input = await readJson(req, body);
  if (input instanceof Response) return input;
  let reply;
  try { reply = await powerNext({ userId: user.id, ...input }); } catch (error) { return unavailable(error); }
  if (reply.status === "refused") {
    if (reply.reason === "stale_session") return refused(user.id, { agentSessionId: input.agentSessionId, generation: input.generation }, reply.reason);
    return Response.json({ status: "refused", code: reply.reason, ...(reply.detail ? { detail: reply.detail } : {}), power: reply.power }, { headers: noStore });
  }
  if (reply.status === "ready") return Response.json(reply, { headers: noStore });
  return Response.json({ status: "dialling", interactionId: reply.interactionId, joinToken: reply.joinToken, expiresAt: reply.expiresAt, to: reply.to,
    line: { label: reply.line.label, number: displayCallerNumber(reply.line.e164) }, power: reply.power }, { headers: noStore });
}
