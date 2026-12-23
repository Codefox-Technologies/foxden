import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { repairBody, repairCalling } from "@/lib/admin/calling-repair";

export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const input = await readBody(req, repairBody);
  if (input instanceof Response) return input;
  const result = await repairCalling(tenantId, { userId: user.id, req }, input);
  if (result === "stale") return json({ code: "stale_version" }, 409);
  if (result === "unverified") return json({ code: "profile_unverified",
    message: "The change couldn’t be verified. Check the outbound profile under Phone provider. The saved limits are unchanged." }, 409);
  return json({ applied: input.action, value: input.value });
}
