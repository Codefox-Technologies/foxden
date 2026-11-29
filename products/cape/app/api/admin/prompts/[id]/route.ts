import { invalid, json, PATH_ID, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { requestMeta } from "@/lib/admin/access-log";
import { deletePrompt, promptPatch, updatePrompt } from "@/lib/prompts/library";

export const dynamic = "force-dynamic";

/**
 * 0078: one library prompt.
 *   PATCH { name?, text?, source?, voice? } → 200 { prompt } · 400 · 404 · 409 { code: <why AI voice is unavailable> } (as POST)
 *     New words or a new voice on an `ai` prompt voice it again (cached by words and voice); `upload` needs a recording
 *     first (`POST ./audio`).
 *   DELETE → 200 {} · 404 · 409 { code: "prompt_in_use" } (unlink it from its numbers first)
 */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const { id } = await ctx.params;
  if (!PATH_ID.test(id)) return invalid([{ path: "id", message: "invalid_id" }]);
  const body = await readBody(req, promptPatch);
  if (body instanceof Response) return body;
  const result = await updatePrompt({ userId: user.id, meta: requestMeta(req) }, tenantId, id, body);
  if (result.status === "not_found") return json({ code: "not_found" }, 404);
  if (result.status === "invalid") return invalid([{ path: "source", message: result.code }]);
  if (result.status === "voice_unavailable") return json({ code: result.code }, 409);
  return json({ prompt: result.prompt });
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const { id } = await ctx.params;
  if (!PATH_ID.test(id)) return invalid([{ path: "id", message: "invalid_id" }]);
  const result = await deletePrompt({ userId: user.id, meta: requestMeta(req) }, tenantId, id);
  if (result.status === "not_found") return json({ code: "not_found" }, 404);
  if (result.status === "in_use") return json({ code: "prompt_in_use" }, 409);
  return json({});
}
