import { exportAuditCsv } from "@/lib/audit/export";
import { auditQuery } from "@/lib/audit/labels";
import { canReadAudit } from "@/lib/audit/read";
import { currentActor, isSameOrigin } from "@/lib/auth/cookies";
import { attachment } from "@/lib/io/http";

export const dynamic = "force-dynamic";

/** Admins only. */
export async function GET(req: Request) {
  // The export records an `audit.exported` event, so a GET from another site (a sibling subdomain's <img> rides
  // the Lax cookie) must not make one in an admin's name. The page's own link is same-origin; a typed address is
  // "none".
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  const actor = await currentActor();
  if (!actor) return new Response("Sign in first.", { status: 401 });
  if (!canReadAudit(actor)) return new Response("Only a manager can export the audit log.", { status: 403 });
  // A repeated parameter stays a list, so it reads as no filter (textParam / enumParam), as on the page.
  const sp: Record<string, string | string[]> = {};
  for (const [k, v] of new URL(req.url).searchParams) sp[k] = k in sp ? [sp[k]!].flat().concat(v) : v;
  const { filter } = auditQuery(sp);
  const { body } = await exportAuditCsv(actor, filter);
  return attachment(body, `audit-log-${new Date().toISOString().slice(0, 10)}.csv`, "text/csv; charset=utf-8");
}
