import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { requestMeta } from "@/lib/admin/access-log";
import { previewPrompt, previewRequest } from "@/lib/prompts/library";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";

export const dynamic = "force-dynamic";

/** Each preview spends characters on the voice service, hence the limit of 30 a minute. */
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
