import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { consoleUser } from "@/lib/agent/api";
import { requestMeta } from "@/lib/admin/access-log";
import { json, readBody, theTenant } from "@/lib/admin/http";
import { createContact } from "@/lib/contacts/contacts";
import { createInput } from "@/lib/contacts/input";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  if (!rateLimit("contact-create", user.id, { max: 30, windowMs: 60_000 })) return json({ code: "rate_limited" }, 429);
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const body = await readBody(req, createInput);
  if (body instanceof Response) return body;
  const result = await createContact(tenantId, { userId: user.id, meta: requestMeta(req) }, body);
  if (!result.ok) { const { ok: _, status, ...refusal } = result; return json(refusal, status); }
  return json({ id: result.id }, 201);
}
