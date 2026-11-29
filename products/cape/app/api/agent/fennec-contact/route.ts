import { sql } from "drizzle-orm";
import { consoleUser } from "@/lib/agent/api";
import { db } from "@/lib/db/client";
import { contactView } from "@/lib/fennec/contact-view";
import { matchesFor, soleContact } from "@/lib/fennec/lookup";
import { fennecPeer } from "@/lib/fennec/settings";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";

export const dynamic = "force-dynamic";

/**
 * Plan 06 P4: who the console's "Call with Cape" sheet is about. GET ?to=<E.164>&contact=<Fennec id> → { person } —
 * the named contact when Fennec has it on that number, else the number's one match, else null. Asked by Cape's server
 * (the browser never talks to Fennec), which also puts a Fennec do-not-call in force before the agent presses Call.
 */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  // Review M4 (security): a session could otherwise walk Fennec's contacts number by number. A dial sheet asks once.
  if (!rateLimit("fennec-contact", user.id, { max: 30, windowMs: 60_000 }))
    return Response.json({ code: "rate_limited" }, { status: 429, headers: { "cache-control": "no-store" } });
  const url = new URL(req.url);
  const to = url.searchParams.get("to") ?? "", contact = url.searchParams.get("contact");
  if (!/^\+[1-9]\d{6,14}$/.test(to) || (contact !== null && !/^[A-Za-z0-9_.:-]{1,120}$/.test(contact)))
    return Response.json({ code: "invalid_request" }, { status: 400 });
  if (!fennecPeer()) return Response.json({ person: null }, { headers: { "cache-control": "no-store" } });
  const links = await db.execute<{ tenant_id: string; client_id: string }>(sql`SELECT f.tenant_id, f.client_id FROM fennec_links f
    JOIN agent_sessions s ON s.tenant_id = f.tenant_id AND s.user_id = ${user.id} AND s.state = 'active' WHERE f.enabled`);
  for (const l of links) {
    const matches = await matchesFor({ tenantId: l.tenant_id, clientId: l.client_id, e164: to });
    const named = contact ? matches?.find(m => m.contactId === contact) : soleContact(matches);
    const person = contactView(named ? [named] : null)?.people[0] ?? null;
    if (person) return Response.json({ person }, { headers: { "cache-control": "no-store" } });
  }
  return Response.json({ person: null }, { headers: { "cache-control": "no-store" } });
}
