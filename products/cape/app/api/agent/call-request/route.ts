import { z } from "zod/v3";
import { agentRef, consoleUser, readJson, refused } from "@/lib/agent/api";
import { currentAgentSession } from "@/lib/agent/session";
import { callRequestView, createCallRequest } from "@/lib/outbound/call-requests";

export const dynamic = "force-dynamic";

// The MCP tool `place_call` keeps a copy (a route file exports only its handlers).
const callRequestBody = agentRef.extend({
  to: z.string().min(1).max(40),
  purpose: z.enum(["reply", "service", "sales"]),
  fromNumberId: z.string().regex(/^num_[A-Za-z0-9_]{1,40}$/).nullable().optional(),
  fennecContactId: z.string().regex(/^[A-Za-z0-9_.:-]{1,120}$/).nullable().optional(),
}).strict();

/** How long `POST` waits for her console to take the request, and how often it looks (her idle console polls every second). */
const PICKUP_WAIT_MS = 8000, PICKUP_LOOK_MS = 500;
const noStore = { "cache-control": "no-store" };

/**
 * Bastian: an assistant asks her open console to place a call. Nothing is dialled here: the console takes the
 * request on its next offers poll and dials it through `POST /api/agent/dial`, as its Call button does. The answer waits
 * a few seconds for that, so it usually already carries the call (`interactionId`) or the refusal.
 */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const body = await readJson(req, callRequestBody);
  if (body instanceof Response) return body;
  const session = await currentAgentSession(user.id, body.agentSessionId, body.generation);
  if (!session) return refused(user.id, body, "stale_session");
  const made = await createCallRequest({ tenantId: session.tenantId, userId: user.id, agentSessionId: session.id, to: body.to, purpose: body.purpose,
    fromNumberId: body.fromNumberId ?? null, fennecContactId: body.fennecContactId ?? null, requestedBy: req.headers.get("user-agent") ?? "" });
  if ("refused" in made) return Response.json({ code: made.refused, requestId: made.id }, { status: 409, headers: noStore });
  const until = Date.now() + PICKUP_WAIT_MS;
  let view = await callRequestView(made.id, user.id);
  while (view?.state === "pending" && Date.now() < until) {
    await new Promise(resolve => setTimeout(resolve, PICKUP_LOOK_MS));
    view = await callRequestView(made.id, user.id);
  }
  return Response.json(view, { headers: noStore });
}

/** One of her requests: pending, dialling (with the call's progress), refused (why) or expired. */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const id = new URL(req.url).searchParams.get("requestId") ?? "";
  if (!/^clr_[A-Za-z0-9]{16}$/.test(id)) return Response.json({ code: "invalid_request" }, { status: 400 });
  const view = await callRequestView(id, user.id);
  return view ? Response.json(view, { headers: noStore }) : Response.json({ code: "not_found" }, { status: 404, headers: noStore });
}
