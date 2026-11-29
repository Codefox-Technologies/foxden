import { z } from "zod/v3";
import { eq } from "drizzle-orm";
import { unavailable } from "@/lib/agent/api";
import { requestMeta } from "@/lib/admin/access-log";
import { invalid, json, PATH_ID, readBody, requireRole } from "@/lib/admin/http";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { forceAgentOffline } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const body = z.object({ reason: z.string().trim().min(1).max(200) }).strict();

/** `03` §2.7: a lead forces an agent offline, with a required reason. On a call it is queued (`pending`) until the call and its wrap-up end. */
export async function POST(req: Request, ctx: { params: Promise<{ userId: string }> }) {
  const lead = await requireRole(req, "lead", true);
  if (lead instanceof Response) return lead;
  const { userId } = await ctx.params;
  if (!PATH_ID.test(userId)) return invalid([{ path: "userId", message: "invalid_id" }]);
  const input = await readBody(req, body);
  if (input instanceof Response) return input;
  const [target] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId));
  if (!target) return json({ code: "not_found" }, 404);
  let result;
  // The access-log row is written by the engine, in the decision that ends the session (DI A4).
  try { result = await forceAgentOffline({ userId, byUserId: lead.id, reason: input.reason, ...requestMeta(req) }); }
  catch (error) { return unavailable(error); }
  if (result.status === "refused") return json({ code: result.reason }, 409);
  return json(result.status === "pending" ? { ok: true, pending: true } : { ok: true });
}
