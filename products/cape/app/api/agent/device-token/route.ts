import { agentRef, consoleUser, readJson, refused, unavailable } from "@/lib/agent/api";
import { z } from "zod/v3";
import { deviceToken } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

/** PO-4: minted by the worker, which holds the key; this route only relays. */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const body = await readJson(req, agentRef.extend({ purpose: z.enum(["call", "preflight"]).optional() }));
  if (body instanceof Response) return body;
  let reply;
  try { reply = await deviceToken({ userId: user.id, ...body }); } catch (error) {
    // The console is told agent_leg_unavailable — or, review F5, the engine's own
    // named refusal (reconnecting; no phone provider) — and the cause is logged here
    // (flake). "engine_unavailable" means the worker answered 503 and its
    // own log names why; a socket error or timeout means it never answered.
    const cause = (error as { cause?: { code?: string } })?.cause?.code;
    console.error(`[cape] device token (${body.purpose ?? "call"}) for ${user.id} not relayed: ${error instanceof Error ? `${error.name}: ${error.message}` : "unknown"}${cause ? ` (${cause})` : ""}`);
    return unavailable(error);
  }
  if (reply.status === "refused") return refused(user.id, body, reply.reason);
  const { status: _status, ...token } = reply;
  return Response.json(token, { headers: { "cache-control": "no-store" } });
}
