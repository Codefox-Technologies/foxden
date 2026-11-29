import { z } from "zod/v3";
import { agentRef, consoleUser, readJson, refused, unavailable } from "@/lib/agent/api";
import { recordingPauseAction } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const body = agentRef.extend({ interactionId: z.string().regex(/^int_[A-Za-z0-9]{16}$/), action: z.enum(["pause", "resume"]) }).strict();

/**
 * Stage 5d (plan 04 Phase 3): Pause recording / Resume recording — a "sensitive details" pause, never a PCI claim
 * (founder decision D2). 202 `{ pauseId }`: decided; whether the provider has paused (read back) or resumed rides
 * `GET /api/agent/status` (`recording`). Pause on a paused call is the same pause.
 *   409 { code }: pause_unproven (until the line's real call), pause_unsupported (a driver with no path to evidence), not_recording,
 *   not_paused, not_your_call, call_ended, and the session's own codes.
 */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const input = await readJson(req, body);
  if (input instanceof Response) return input;
  let reply;
  try { reply = await recordingPauseAction({ userId: user.id, ...input }); } catch (error) { return unavailable(error); }
  if (reply.status === "refused") return refused(user.id, input, reply.reason);
  return Response.json({ pauseId: reply.pauseId }, { status: 202, headers: { "cache-control": "no-store" } });
}
