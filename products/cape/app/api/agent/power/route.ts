import { z } from "zod/v3";
import { agentRef, consoleUser, readJson, refused, unavailable } from "@/lib/agent/api";
import { powerAct } from "@/lib/voice/inbound";
import { readPowerForUser } from "@/lib/engine/power";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };
const body = z.discriminatedUnion("action", [
  agentRef.extend({ action: z.literal("start"), campaignId: z.string().regex(/^cmp_[A-Za-z0-9]{16}$/) }).strict(),
  agentRef.extend({ action: z.enum(["pause", "resume", "stop"]) }).strict()]);

/** `GET /api/agent/power` (plan 07 P4): her session's run (or null) and the power campaigns she may start one on. A read. */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  return Response.json(await readPowerForUser(user.id), { headers: noStore });
}

/**
 * `POST /api/agent/power` (plan 07 P3): her power run — `start` on a campaign set to power, `pause` (after this call),
 * `resume`, `stop`. One engine decision each (`lib/engine/power.ts` `powerAction`); the user comes from the session.
 *   200 { power: PowerView }
 *   409 { code: PowerActionRefusal, power } | stale_session / forced_offline
 */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const input = await readJson(req, body);
  if (input instanceof Response) return input;
  let reply;
  try { reply = await powerAct({ userId: user.id, ...input }); } catch (error) { return unavailable(error); }
  if (reply.status === "refused") {
    if (reply.reason === "stale_session") return refused(user.id, input, reply.reason);
    return Response.json({ code: reply.reason, power: reply.power }, { status: 409, headers: noStore });
  }
  return Response.json({ power: reply.power }, { headers: noStore });
}
