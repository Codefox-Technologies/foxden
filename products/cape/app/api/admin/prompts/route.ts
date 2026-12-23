import { invalid, json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { requestMeta } from "@/lib/admin/access-log";
import { createPrompt, listPrompts, promptCreate } from "@/lib/prompts/library";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  return json(await listPrompts(tenantId));
}

export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const body = await readBody(req, promptCreate);
  if (body instanceof Response) return body;
  const result = await createPrompt({ userId: user.id, meta: requestMeta(req) }, tenantId, body);
  if (result.status === "invalid") return invalid([{ path: "source", message: result.code }]);
  if (result.status === "voice_unavailable") return json({ code: result.code }, 409);
  if (result.status !== "ok") return json({ code: "not_found" }, 404);
  return json({ prompt: result.prompt }, 201);
}
