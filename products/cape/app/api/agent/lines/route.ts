import { agentRef, consoleUser, refused } from "@/lib/agent/api";
import { currentAgentSession } from "@/lib/agent/session";
import { outboundLines } from "@/lib/engine/outbound";
import { displayCallerNumber } from "@/lib/calls/display";
import { parsePhoneNumberFromString } from "libphonenumber-js";
import { readCallingSettings, teamOf } from "@/lib/admin/calling";
import { db } from "@/lib/db/client";
import { soleTenantId } from "@/lib/worklist/query";

export const dynamic = "force-dynamic";

/**
 * With no console session named it answers for the install's own tenant, so the pad can show the line while the phone
 * is offline. Read-only; the dial decision re-checks.
 */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const q = new URL(req.url).searchParams;
  let tenantId: string | null;
  if (q.has("agentSessionId")) {
    const ref = agentRef.safeParse({ agentSessionId: q.get("agentSessionId"), generation: Number(q.get("generation")) });
    if (!ref.success) return Response.json({ code: "invalid_request" }, { status: 400 });
    const session = await currentAgentSession(user.id, ref.data.agentSessionId, ref.data.generation);
    if (!session) return refused(user.id, ref.data, "stale_session");
    tenantId = session.tenantId;
  } else tenantId = await soleTenantId();
  if (!tenantId) return Response.json({ code: "no_tenant" }, { status: 409, headers: { "cache-control": "no-store" } });
  const lines = await outboundLines(tenantId);
  const settings = await readCallingSettings(db, tenantId);
  return Response.json({ lines: lines.map(l => ({ id: l.id, label: l.label, number: displayCallerNumber(l.e164),
    country: parsePhoneNumberFromString(l.e164)?.country ?? null })),
    defaultLineId: lines.some(l => l.id === settings.defaultNumberId) ? settings.defaultNumberId : lines[0]?.id ?? null,
    purposes: settings.purposes[teamOf(user)], homeCountry: settings.homeCountry, anyNumber: settings.anyNumber },
    { headers: { "cache-control": "no-store" } });
}
