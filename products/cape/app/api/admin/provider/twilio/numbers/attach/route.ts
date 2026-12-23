import { setupEnv } from "@/lib/provider/account";
import { z } from "zod/v3";
import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { connectLine, copyFromId } from "@/lib/admin/attach-line";
import { env } from "@/lib/config/env";
import { AttachNotApplied, capeWebhooks, fallbackOf, pointTwilioNumber, readTwilioFallback, readTwilioNumber, setupUnsupported, twilioRefusal, twilioSetupClient } from "@/lib/provider";

export const dynamic = "force-dynamic";

const body = z.object({ sid: z.string().trim().regex(/^PN[0-9a-fA-F]{32}$/), move: z.boolean().optional(), copyFromId, clientId: z.string().trim().max(64).optional() }).strict();

/**
 * Point a Twilio number at this Cape, read back before it counts. One pointed elsewhere (another voice URL, a TwiML App, a
 * SIP trunk) moves only with `move: true`. The client a new row routes to is settled before anything is sent to Twilio.
 */
export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const e = setupEnv(env(), req);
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
    return await connectLine({ tenantId, userId: user.id, req, driver: "twilio", e164: number.e164,
      clientId: input.clientId, copyFromId: input.copyFromId }, async () => {
      const want = { ...capeWebhooks(e.BASE_URL), fallbackUrl: await readTwilioFallback() };
      const result = await pointTwilioNumber(setup.client, number, want, input.move === true);
      if (result.status === "refused") return json({ code: result.code, voiceUrl: result.voiceUrl, voiceApplicationSid: result.voiceApplicationSid, trunkSid: result.trunkSid }, 409);
      const from = result.from.kind === "elsewhere" ? result.from.voiceApplicationSid ?? result.from.trunkSid ?? result.from.voiceUrl : null;
      return { status: result.status, detail: { driver: "twilio", sid: number.sid, from, to: want.voiceUrl }, extra: { fallback: fallbackOf(result.number) } };
    });
  } catch (error) {
    if (error instanceof AttachNotApplied) return error.response("Twilio");
    const refused = twilioRefusal(error); if (refused) return refused; throw error;
  }
}
