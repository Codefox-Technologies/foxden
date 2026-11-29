import { z } from "zod/v3";
import { agentRef, consoleUser, readJson, refused, unavailable } from "@/lib/agent/api";
import { noteLine } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const body = agentRef.extend({ up: z.boolean(), reason: z.string().max(200).nullable() }).strict();

/**
 * EC console watchdog: this console's phone line dropped, or came back. Down, the console takes no offers and
 * stops counting as present (MW-2) or available (transfers) at once, with its reason in the log; up, it is back.
 */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const input = await readJson(req, body);
  if (input instanceof Response) return input;
  let reply;
  try { reply = await noteLine({ userId: user.id, ...input }); } catch (error) { return unavailable(error); }
  if (reply.status === "refused") return refused(user.id, input, reply.reason);
  return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
}
