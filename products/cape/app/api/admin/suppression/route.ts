import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { addSuppression, listSuppression, removeSuppression, suppressionPostIn } from "@/lib/outbound/suppression";
import { numberRefusal } from "@/lib/outbound/number";
import { homeCountryOf } from "@/lib/admin/calling";
import { db } from "@/lib/db/client";

export const dynamic = "force-dynamic";

/**
 * Plan 03 P2: the do-not-call list (Settings → Do not call). Admin only.
 *   GET  ?removed=1          → { entries } in force (and, with `removed`, the removed ones too)
 *   POST { action: "add", number, reason? }    → 201 { entry } | 409 { code: "already_listed" } | 400 invalid number
 *   POST { action: "remove", id, reason? }     → 200 { entry } | 404
 * Every change writes its access-log row in the same transaction. Entries are never deleted: removal keeps the
 * entry, who added it and why, and records who removed it.
 */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  return json({ entries: await listSuppression(tenantId, { removed: new URL(req.url).searchParams.get("removed") === "1" }),
    homeCountry: await homeCountryOf(db, tenantId) });
}

export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const home = await homeCountryOf(db, tenantId);
  const body = await readBody(req, suppressionPostIn(home));
  if (body instanceof Response) return body;
  if (body.action === "remove") {
    const entry = await removeSuppression({ userId: user.id, req }, tenantId, body.id, body.reason);
    return entry ? json({ entry }) : json({ code: "not_found" }, 404);
  }
  const result = await addSuppression({ userId: user.id, req }, tenantId, body);
  if (result.status === "invalid_number") return json({ code: "invalid_request", issues: [{ path: "number", message: numberRefusal(home) }] }, 400);
  if (result.status === "exists") return json({ code: "already_listed", id: result.id }, 409);
  return json({ entry: result.entry }, 201);
}
