import { z } from "zod/v3";
import { agentRef, consoleUser, readJson, refused, unavailable } from "@/lib/agent/api";
import { displayCallerNumber } from "@/lib/calls/display";
import { powerNext } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };
const body = agentRef.extend({ dial: z.boolean().optional() }).strict();

/**
 * A refusal is a 200: the countdown asks between every call. on_call, wrapup_owed, offer_ringing and not_running
 * leave the run as it was; the rest paused it (session_gone stopped it).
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
