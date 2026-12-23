import { consoleUser } from "@/lib/agent/api";
import { requestMeta } from "@/lib/admin/access-log";
import { json, PATH_ID, readBody, theTenant } from "@/lib/admin/http";
import { getContact, updateContact } from "@/lib/contacts/contacts";
import { updateInput } from "@/lib/contacts/input";

export const dynamic = "force-dynamic";

const missing = () => json({ code: "not_found", message: "This contact isn’t there any more. Go back to Contacts to find who you need." }, 404);

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  if (!PATH_ID.test(id)) return missing();
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const found = await getContact(tenantId, user, id);
  return found ? json({ contact: found }) : missing();
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  if (!PATH_ID.test(id)) return missing();
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const body = await readBody(req, updateInput);
  if (body instanceof Response) return body;
  const result = await updateContact(tenantId, { userId: user.id, meta: requestMeta(req) }, id, body);
  if (!result.ok) { const { ok: _, status, ...refusal } = result; return json(refusal, status); }
  return json({ ok: true });
}
