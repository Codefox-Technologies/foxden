import { z } from "zod/v3";
import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { releaseFromReview } from "@/lib/recording/release";

export const dynamic = "force-dynamic";

const body = z.object({ reason: z.string().max(500) }).strict();

/**
 * Stage 5d review I5: an admin's **Release from review** of a recording held for review (a sensitive-details pause the
 * import could not place in it, or one the provider undid). It needs a reason, is written to the access log in the same
 * transaction, and moves the segment back to normal access (`imported`). It is never sent to AI: its pause is still not
 * placed (`judge` says `pause_not_found`), and nothing queues it.
 *   400 a blank reason · 404 · 409 `not_held_for_review`.
 */
export async function POST(req: Request, ctx: { params: Promise<{ segmentId: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const { segmentId } = await ctx.params;
  if (!/^rsg_[A-Za-z0-9]{16}$/.test(segmentId)) return json({ code: "invalid_request" }, 400);
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const input = await readBody(req, body);
  if (input instanceof Response) return input;
  const reason = input.reason.trim();
  if (!reason) return json({ code: "reason_required", field: "reason" }, 400);
  const result = await releaseFromReview({ userId: user.id, req }, tenantId, segmentId, reason);
  if (result === "not_found") return json({ code: "not_found" }, 404);
  if (result === "not_held") return json({ code: "not_held_for_review" }, 409);
  return json({ ok: true, importState: "imported" });
}
