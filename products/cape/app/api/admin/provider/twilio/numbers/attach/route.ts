import { z } from "zod/v3";
import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { logAccess } from "@/lib/admin/access-log";
import { upsertProviderNumber } from "@/lib/admin/provider-number";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { AttachNotApplied, capeWebhooks, clientFor, fallbackOf, numberTargets, pointTwilioNumber, readTwilioFallback, readTwilioNumber, setupUnsupported, twilioRefusal, twilioSetupClient } from "@/lib/provider";

export const dynamic = "force-dynamic";

const body = z.object({ sid: z.string().trim().regex(/^PN[0-9a-fA-F]{32}$/), move: z.boolean().optional(), clientId: z.string().trim().max(64).optional() }).strict();

/**
 * Point a Twilio account number at this Cape — read back before it counts — and
 * give it its `numbers` row (the Twilio twin of `../../../numbers/attach`). A
 * number already pointed here is left alone; one pointed elsewhere (another
 * voice URL, a TwiML App, a SIP trunk) moves only with `move: true` (the
 * screen's "Move it"). Its voice fallback becomes the saved outage Bin, when
 * Settings → Provider has one (`lib/provider/twilio/fallback.ts`). Access-logged. The client a
 * new row routes to is settled before anything is sent to Twilio.
 */
export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const e = env();
  const unsupported = setupUnsupported(e, "twilio");
  if (unsupported) return unsupported;
  const input = await readBody(req, body);
  if (input instanceof Response) return input;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const setup = twilioSetupClient(e);
  if (!setup) return json({ code: "twilio_not_configured" }, 409);
  try {
    const number = await readTwilioNumber(setup.client, input.sid);
    if (!number) return json({ code: "not_found" }, 404);
    const known = (await numberTargets(tenantId)).capeNumbers.has(number.e164);
    const client = known ? null : await clientFor(tenantId, input.clientId);
    if (client && "code" in client) return json({ code: client.code, field: "clientId" }, 422);
    const want = { ...capeWebhooks(e.BASE_URL), fallbackUrl: await readTwilioFallback() };
    const result = await pointTwilioNumber(setup.client, number, want, input.move === true);
    if (result.status === "refused") return json({ code: result.code, voiceUrl: result.voiceUrl, voiceApplicationSid: result.voiceApplicationSid, trunkSid: result.trunkSid }, 409);
    const upserted = await upsertProviderNumber(sql, { e164: result.number.e164, driver: "twilio", clientId: client?.clientId });
    if (!("row" in upserted)) throw new Error(`provider_number_upsert_${upserted.status}`);
    const from = result.from.kind === "elsewhere" ? result.from.voiceApplicationSid ?? result.from.trunkSid ?? result.from.voiceUrl : null;
    await logAccess(db, { userId: user.id, action: "admin.provider.number_attach", subject: `number:${upserted.row.id}`, req,
      detail: { driver: "twilio", sid: number.sid, e164: result.number.e164, status: result.status, from, to: want.voiceUrl, row: upserted.status } });
    return json({ status: result.status, e164: result.number.e164, numberId: upserted.row.id, created: upserted.status === "created", fallback: fallbackOf(result.number) });
  } catch (error) {
    if (error instanceof AttachNotApplied) return error.response("Twilio");
    const refused = twilioRefusal(error); if (refused) return refused; throw error;
  }
}
