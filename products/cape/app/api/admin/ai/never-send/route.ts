import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { addNeverSend, listNeverSend, neverSendPost } from "@/lib/ai/policy";
import { homeCountryOf } from "@/lib/admin/calling";
import { db } from "@/lib/db/client";
import { inCountry } from "@/lib/outbound/rule-words";

export const dynamic = "force-dynamic";

/**
 * Plan 05 A1: the "never send to AI" numbers (until M0.5's erasure/objection list exists). Admin only.
 *   GET → { numbers, homeCountry } (0100: the country a number typed without its country code is read in)
 *   POST { e164, reason? } → 201 { number } | 409 { code: "already_listed" } | 400 (not a number)
 */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  return json({ numbers: await listNeverSend(tenantId), homeCountry: await homeCountryOf(db, tenantId) });
}

export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const body = await readBody(req, neverSendPost);
  if (body instanceof Response) return body;
  const home = await homeCountryOf(db, tenantId);
  const result = await addNeverSend({ userId: user.id, req }, tenantId, body, home);
  if (result.status === "invalid_number") return json({ code: "invalid_request", issues: [{ path: "e164", message: `That isn’t a number we can read. Type it with its country code, or as a number in ${inCountry(home)}.` }] }, 400);
  if (result.status === "exists") return json({ code: "already_listed" }, 409);
  return json({ number: result.number }, 201);
}
