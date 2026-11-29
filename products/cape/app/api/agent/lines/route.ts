import { agentRef, consoleUser, refused } from "@/lib/agent/api";
import { currentAgentSession } from "@/lib/agent/session";
import { outboundLines } from "@/lib/engine/outbound";
import { displayCallerNumber } from "@/lib/calls/display";
import { parsePhoneNumberFromString } from "libphonenumber-js";
import { readCallingSettings, teamOf } from "@/lib/admin/calling";
import { db } from "@/lib/db/client";

export const dynamic = "force-dynamic";

/**
 * The dial pad's "Call from" (review 3a M4): the tenant's lines on this instance's driver, oldest first, and Settings →
 * Calling's fallback line when it still is one (plan 03 P3; `defaultLineId`, else the oldest). The pad starts on
 * Automatic — no line sent, so the dial chooses by the number (`dialLine`) — and the dial-basis read names the line a
 * typed number will take. Also the kinds of call this agent's team may make (`purposes`), so the pad offers only those, and
 * (0100) the home country, where a number typed without its country code is read.
 * Read-only; the dial decision re-checks both.
 */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const q = new URL(req.url).searchParams;
  const ref = agentRef.safeParse({ agentSessionId: q.get("agentSessionId"), generation: Number(q.get("generation")) });
  if (!ref.success) return Response.json({ code: "invalid_request" }, { status: 400 });
  const session = await currentAgentSession(user.id, ref.data.agentSessionId, ref.data.generation);
  if (!session) return refused(user.id, ref.data, "stale_session");
  const lines = await outboundLines(session.tenantId);
  const settings = await readCallingSettings(db, session.tenantId);
  return Response.json({ lines: lines.map(l => ({ id: l.id, label: l.label, number: displayCallerNumber(l.e164),
    country: parsePhoneNumberFromString(l.e164)?.country ?? null })),
    defaultLineId: lines.some(l => l.id === settings.defaultNumberId) ? settings.defaultNumberId : lines[0]?.id ?? null,
    purposes: settings.purposes[teamOf(user)], homeCountry: settings.homeCountry },
    { headers: { "cache-control": "no-store" } });
}
