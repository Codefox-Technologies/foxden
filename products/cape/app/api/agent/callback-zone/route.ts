import { and, eq } from "drizzle-orm";
import { consoleUser } from "@/lib/agent/api";
import { db } from "@/lib/db/client";
import { interactions, legs } from "@/lib/db/schema/engine";
import { agentSessions } from "@/lib/db/schema/scope";
import { calleeOf } from "@/lib/engine/callbacks";
import { displayCallerNumber } from "@/lib/calls/display";

export const dynamic = "force-dynamic";

/** Only for an agent who had a leg on the call. */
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
