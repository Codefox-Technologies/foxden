import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { requestMeta } from "@/lib/admin/access-log";
import { json, readBody, theTenant } from "@/lib/admin/http";
import { consoleUser } from "@/lib/agent/api";
import { addCallAsLead, callFennecContact, callWorthKnowing, CALL_ID, leadInput } from "@/lib/fennec/lead";

export const dynamic = "force-dynamic";

/**
 * An unknown caller becomes a lead in Fennec (`lib/fennec/lead.ts`). Both are asked of Fennec by Cape's server, for a
 * call the person may see and a client whose Fennec link is on.
 *
 * `GET ?interactionId=` → `{ contact }`: who Fennec has on the call's number: `people` (one to five), an empty
 * `people` when Fennec answered that nobody has it, or null while the client is not linked, the number was withheld
 * or Fennec has not answered. 404 for a call that is not hers to see.
 * With `about=know` → `{ know }`: up to four lines worth knowing before talking to that one person, in Fennec's words;
 * empty when there is nothing, nobody, or she may not open Fennec.
 *
 * `POST { interactionId, name? }` → `{ contact, created }`: the caller added as a lead, and the card to show for
 * them ("Open in Customers"). A second press for the same call answers the same lead, `created` false. 409
 * `fennec_link_off` or `number_withheld`; 502 `fennec_unreachable`. Kept in the Activity log.
 */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  // The same guard as the dial sheet's lookup: a session must not walk Fennec's contacts call by call.
  if (!rateLimit("fennec-lead-read", user.id, { max: 60, windowMs: 60_000 })) return json({ code: "rate_limited" }, 429);
  const query = new URL(req.url).searchParams;
  const interactionId = query.get("interactionId") ?? "";
  if (!CALL_ID.test(interactionId)) return json({ code: "invalid_request" }, 400);
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const found = query.get("about") === "know" ? await callWorthKnowing(tenantId, user, interactionId) : await callFennecContact(tenantId, user, interactionId);
  return found === "not_found" ? json({ code: "not_found" }, 404) : json(found);
}

export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  if (!rateLimit("fennec-lead", user.id, { max: 30, windowMs: 60_000 })) return json({ code: "rate_limited" }, 429);
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const body = await readBody(req, leadInput);
  if (body instanceof Response) return body;
  const added = await addCallAsLead(tenantId, user, { interactionId: body.interactionId, name: body.name ?? null }, requestMeta(req));
  return added.ok ? json({ contact: added.contact, created: added.created }) : json({ code: added.code, message: added.message }, added.status);
}
