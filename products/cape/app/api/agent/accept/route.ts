import { z } from "zod/v3";
import { agentRef, consoleUser, readJson, refused, unavailable } from "@/lib/agent/api";
import { acceptOffer } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const accept = agentRef.extend({ interactionId: z.string().regex(/^int_[A-Za-z0-9]{16}$/) }).strict();

/** The engine mints a single-use join token; the leg is admitted at join time. */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const body = await readJson(req, accept);
  if (body instanceof Response) return body;
  let reply;
  try { reply = await acceptOffer({ userId: user.id, ...body }); } catch (error) { return unavailable(error); }
  if (reply.status === "refused") return refused(user.id, body, reply.reason);
  return Response.json({ joinToken: reply.joinToken, expiresAt: reply.expiresAt, interactionId: reply.interactionId },
    { headers: { "cache-control": "no-store" } });
}
