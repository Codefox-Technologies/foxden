import { z } from "zod/v3";
import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { logAccess } from "@/lib/admin/access-log";
import { upsertProviderNumber } from "@/lib/admin/provider-number";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { activeSetupApi, AttachNotApplied, attachNumber, clientFor, numberTargets, readAccountNumber, setupUnsupported } from "@/lib/provider";

export const dynamic = "force-dynamic";

const body = z.object({ phoneNumberId: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/), move: z.boolean().optional(), clientId: z.string().trim().max(64).optional() }).strict();

/**
 * Stage 6 B3: put an account number on Cape's TeXML app — read back before it
 * counts — and give it its `numbers` row. A number already there is left alone;
 * one on another connection moves only with `move: true` (the screen's "Move
 * it"). Access-logged. The client a new row routes to is settled
 * before anything is sent to Telnyx.
 */
export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const e = env();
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
  const known = (await numberTargets(tenantId)).capeNumbers.has(number.phone_number);
  const client = known ? null : await clientFor(tenantId, input.clientId);
  if (client && "code" in client) return json({ code: client.code, field: "clientId" }, 422);
  let result;
  try { result = await attachNumber(active.api, active.texmlAppId, number, input.move === true); }
  catch (error) { if (error instanceof AttachNotApplied) return error.response("Telnyx"); throw error; }
  if (result.status === "refused") return json({ code: result.code, connectionId: result.connectionId, connectionName: result.connectionName }, 409);
  const upserted = await upsertProviderNumber(sql, { e164: result.number.phone_number, driver: "telnyx", clientId: client?.clientId });
  if (!("row" in upserted)) throw new Error(`provider_number_upsert_${upserted.status}`);
  await logAccess(db, { userId: user.id, action: "admin.provider.number_attach", subject: `number:${upserted.row.id}`, req,
    detail: { e164: result.number.phone_number, status: result.status, from: result.from, to: active.texmlAppId, row: upserted.status } });
  return json({ status: result.status, e164: result.number.phone_number, numberId: upserted.row.id, created: upserted.status === "created" });
}
