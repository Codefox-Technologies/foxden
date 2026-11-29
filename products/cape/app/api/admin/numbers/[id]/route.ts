import { invalid, json, PATH_ID, readBody, requireRole } from "@/lib/admin/http";
import { numberPatch, patchNumber } from "@/lib/admin/numbers";
import { driverConfig } from "@/lib/driver/config";

export const dynamic = "force-dynamic";

const PROVIDER: Record<string, string> = { twilio: "Twilio", telnyx: "Telnyx" };

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  if (!PATH_ID.test(id)) return invalid([{ path: "id", message: "invalid_id" }]);
  const body = await readBody(req, numberPatch);
  if (body instanceof Response) return body;
  const result = await patchNumber({ userId: user.id, req }, id, body);
  if (result.status === "not_found") return json({ code: "not_found" }, 404);
  // A number on the other driver (`numberDriverIssue`) is no field the admin can fix here: it read "Check the highlighted
  // fields" and "Validation: driver_not_instance_driver". Said in words, with what moves it.
  if (result.status === "invalid" && result.issues.some(i => i.path === "driver")) {
    const runs = PROVIDER[driverConfig().id] ?? driverConfig().id;
    return json({ code: "number_on_other_driver", message: `This number was set up on another phone provider than the ${runs} this server runs on, so it can’t be changed or answered here. Only a number on this server’s ${runs} account rings here: attach one in Settings → Provider.` }, 409);
  }
  if (result.status === "invalid") return invalid(result.issues);
  return json({ number: result.number });
}
