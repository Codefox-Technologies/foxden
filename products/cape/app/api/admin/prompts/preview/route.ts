import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { requestMeta } from "@/lib/admin/access-log";
import { previewPrompt, previewRequest } from "@/lib/prompts/library";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";

export const dynamic = "force-dynamic";

/**
 * 0078: hear words in an AI voice before saving them.
 *   POST { text, voice } → 200 { previewUrl } · 503 { code: <why AI voice is unavailable> } · 429 rate_limited
 * The audio is cached by words and voice like a saved prompt's, so saving the same words afterwards costs nothing more.
 * Each preview spends characters on the voice service, so an admin gets 30 a minute.
 */
export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  if (!rateLimit("prompt-preview", user.id, { max: 30, windowMs: 60_000 })) return json({ code: "rate_limited" }, 429);
  const body = await readBody(req, previewRequest);
  if (body instanceof Response) return body;
  const result = await previewPrompt({ userId: user.id, meta: requestMeta(req) }, tenantId, body);
  if (result.status === "unavailable") return json({ code: result.code }, 503);
  return json({ previewUrl: result.previewUrl });
}
