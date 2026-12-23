import type { z } from "zod/v3";
import { requestMeta } from "@/lib/admin/access-log";
import { invalid, json, PATH_ID, readBody, requireRole } from "@/lib/admin/http";
import type { User } from "@/lib/auth/bootstrap";
import { unavailable } from "@/lib/agent/api";

export async function leadWrite<T>(req: Request, id: string, schema: z.ZodType<T>,
  run: (lead: User, input: T, meta: { ip: string | null; userAgent: string | null }) => Promise<{ status: string; reason?: string }>): Promise<Response> {
  const lead = await requireRole(req, "lead", true);
  if (lead instanceof Response) return lead;
  if (!PATH_ID.test(id)) return invalid([{ path: "id", message: "invalid_id" }]);
  const input = await readBody(req, schema);
  if (input instanceof Response) return input;
  let result;
  try { result = await run(lead, input, requestMeta(req)); }
  catch (error) { return unavailable(error); }
  if (result.status === "refused") return json({ code: result.reason }, result.reason === "not_found" ? 404 : 409);
  return json(result);
}
