import { z } from "zod/v3";
import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { releaseFromReview } from "@/lib/recording/release";

export const dynamic = "force-dynamic";

const body = z.object({ reason: z.string().max(500) }).strict();

/**
 * The reason is logged in the same transaction. The recording is never sent to AI afterwards: its pause is still not
 * placed (`pause_not_found`).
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
