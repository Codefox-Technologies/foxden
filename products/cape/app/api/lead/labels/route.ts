import { z } from "zod/v3";
import { requestMeta } from "@/lib/admin/access-log";
import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { saveLabel } from "@/lib/ai/labels";

export const dynamic = "force-dynamic";

const body = z.object({ interactionId: z.string().regex(/^int_[A-Za-z0-9]{16}$/), transcriptId: z.string().regex(/^trn_[A-Za-z0-9]{16}$/),
  outcome: z.string().regex(/^[a-z_]{1,40}$/) }).strict();

/**
 * Plan 05 A4: a lead's blind label of one call's outcome — an outcome of the call's own set, or `unclear`. Refused
 * (409) on a call the lead took, an outcome outside the set, or a second label of the same call; 404 when not found.
 *   POST { interactionId, transcriptId, outcome } → 201 { id }
 */
export async function POST(req: Request) {
  const lead = await requireRole(req, "lead", true);
  if (lead instanceof Response) return lead;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const input = await readBody(req, body);
  if (input instanceof Response) return input;
  const result = await saveLabel(lead, tenantId, input, requestMeta(req));
  if (result.status === "refused") return json({ code: result.reason }, result.reason === "not_found" ? 404 : 409);
  return json({ id: result.id }, 201);
}
