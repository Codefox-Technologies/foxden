import { readCapped } from "@codefox/shared/http/body.ts";
import { invalid, json, PATH_ID, requireRole, theTenant } from "@/lib/admin/http";
import { requestMeta } from "@/lib/admin/access-log";
import { attachUpload } from "@/lib/prompts/library";
import { UPLOAD_MAX_BYTES } from "@/lib/prompts/slots";

export const dynamic = "force-dynamic";

/**
 * The file is the raw body, read by its bytes, never its name or declared type. nginx gives this one location 6 MB
 * (`deploy/nginx-calls.codefox.ai.conf`); the rest of the console keeps 2 MB.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const { id } = await ctx.params;
  if (!PATH_ID.test(id)) return invalid([{ path: "id", message: "invalid_id" }]);
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > UPLOAD_MAX_BYTES) return json({ code: "audio_too_large" }, 413);
  // Read a chunk at a time and abandoned the moment it passes the cap.
  const bytes = await readCapped(req, UPLOAD_MAX_BYTES);
  if (!bytes) return json({ code: "audio_too_large" }, 413);
  const result = await attachUpload({ userId: user.id, meta: requestMeta(req) }, tenantId, id, Buffer.from(bytes.buffer));
  if (result.status === "not_found") return json({ code: "not_found" }, 404);
  if (result.status === "refused") {
    const status = result.code === "audio_too_large" ? 413 : result.code === "audio_not_wav_or_mp3" || result.code === "audio_format_unsupported" || result.code === "audio_unreadable" ? 415 : 400;
    return json({ code: result.code }, status);
  }
  if (result.status !== "ok") return json({ code: "invalid_request" }, 400);
  return json({ prompt: result.prompt });
}
