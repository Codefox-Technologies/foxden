import { and, eq } from "drizzle-orm";
import { consoleUser } from "@/lib/agent/api";
import { db } from "@/lib/db/client";
import { interactions, legs } from "@/lib/db/schema/engine";
import { agentSessions } from "@/lib/db/schema/scope";
import { calleeOf } from "@/lib/engine/callbacks";
import { displayCallerNumber } from "@/lib/calls/display";

export const dynamic = "force-dynamic";

/**
 * `GET /api/agent/callback-zone?interactionId=` (plan 03 P5): the time zone a callback booked on this call is read in —
 * the callee's, from their number's country, else the line's (`source`) — for the wrap-up's picker. Only for an agent
 * who had a leg on the call (the wrap-up's own rule). Read-only; the wrap-up's booking works it out again.
 *   200 { zone, source: "number" | "line", number } · 404 { code: "not_found" }
 */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const interactionId = new URL(req.url).searchParams.get("interactionId") ?? "";
  if (!/^int_[A-Za-z0-9]{16}$/.test(interactionId)) return Response.json({ code: "invalid_request" }, { status: 400 });
  const headers = { "cache-control": "no-store" };
  const [interaction] = await db.select().from(interactions).where(eq(interactions.id, interactionId));
  const mine = interaction ? await db.select({ id: legs.id }).from(legs).innerJoin(agentSessions, eq(agentSessions.id, legs.agentSessionId))
    .where(and(eq(legs.interactionId, interaction.id), eq(legs.role, "agent"), eq(agentSessions.userId, user.id))).limit(1) : [];
  if (!interaction || !mine.length) return Response.json({ code: "not_found" }, { status: 404, headers });
  const callee = await calleeOf(db, interaction);
  return Response.json({ zone: callee.zone, source: callee.zoneSource, number: callee.e164 ? displayCallerNumber(callee.e164) : null }, { headers });
}
