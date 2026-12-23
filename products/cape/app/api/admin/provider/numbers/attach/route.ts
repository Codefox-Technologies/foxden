import { setupEnv } from "@/lib/provider/account";
import { z } from "zod/v3";
import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { connectLine, copyFromId } from "@/lib/admin/attach-line";
import { env } from "@/lib/config/env";
import { activeSetupApi, AttachNotApplied, attachNumber, readAccountNumber, setupUnsupported } from "@/lib/provider";

export const dynamic = "force-dynamic";

const body = z.object({ phoneNumberId: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/), move: z.boolean().optional(), copyFromId, clientId: z.string().trim().max(64).optional() }).strict();

/**
 * Put an account number on Cape's TeXML app, read back before it counts. One on another connection moves only with
 * `move: true`. The client a new row routes to is settled before anything is sent to Telnyx.
 */
export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const e = setupEnv(env(), req);
  const unsupported = setupUnsupported(e);
  if (unsupported) return unsupported;
  const input = await readBody(req, body);
  if (input instanceof Response) return input;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const active = await activeSetupApi(e);
  if ("refused" in active) return active.refused;
  const number = await readAccountNumber(active.api, input.phoneNumberId);
  if (!number) return json({ code: "not_found" }, 404);
  return connectLine({ tenantId, userId: user.id, req, driver: "telnyx", e164: number.phone_number,
    clientId: input.clientId, copyFromId: input.copyFromId }, async () => {
    let result;
    try { result = await attachNumber(active.api, active.texmlAppId, number, input.move === true); }
    catch (error) { if (error instanceof AttachNotApplied) return error.response("Telnyx"); throw error; }
    if (result.status === "refused") return json({ code: result.code, connectionId: result.connectionId, connectionName: result.connectionName }, 409);
    return { status: result.status, detail: { from: result.from, to: active.texmlAppId } };
  });
}
