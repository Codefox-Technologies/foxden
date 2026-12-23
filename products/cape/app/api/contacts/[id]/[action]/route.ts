import { requestMeta } from "@/lib/admin/access-log";
import { json, PATH_ID, requireRole, theTenant } from "@/lib/admin/http";
import { archiveContact, restoreContact } from "@/lib/contacts/contacts";

export const dynamic = "force-dynamic";

const CHANGES = { archive: archiveContact, restore: restoreContact };

/**
 * Archiving frees the contact's numbers to save on another contact, so a restore is refused when one was saved
 * meanwhile.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string; action: string }> }) {
  const user = await requireRole(req, "lead", true);
  if (user instanceof Response) return user;
  const { id, action } = await ctx.params;
  if (!PATH_ID.test(id) || !Object.hasOwn(CHANGES, action)) return json({ code: "not_found" }, 404);
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const result = await CHANGES[action as keyof typeof CHANGES](tenantId, { userId: user.id, meta: requestMeta(req) }, id);
  if (!result.ok) { const { ok: _, status, ...refusal } = result; return json(refusal, status); }
  return json({ ok: true });
}
