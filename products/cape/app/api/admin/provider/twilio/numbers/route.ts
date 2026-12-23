import { setupEnv } from "@/lib/provider/account";
import { copySources } from "@/lib/admin/attach-line";
import { countryOf } from "@/lib/outbound/number";
import { json, requireRole, theTenant } from "@/lib/admin/http";
import { env } from "@/lib/config/env";
import { capeWebhooks, fallbackOf, listTwilioNumbers, numberTargets, pointedHere, setupUnsupported, targetOf, twilioRefusal, twilioSetupClient } from "@/lib/provider";

export const dynamic = "force-dynamic";

/** `complete`: pointed here with Cape's status callback too. Without it every hang-up waits out its deadline. */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const e = setupEnv(env(), req);
  const unsupported = setupUnsupported(e, "twilio");
  if (unsupported) return unsupported;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const setup = twilioSetupClient(e);
  if (!setup) return json({ code: "twilio_not_configured" }, 409);
  let listed;
  try { listed = await listTwilioNumbers(setup.client); }
  catch (error) { const refused = twilioRefusal(error); if (refused) return refused; throw error; }
  const want = capeWebhooks(e.BASE_URL);
  const { clients, capeNumbers } = await numberTargets(tenantId);
  return json({ accountSid: setup.accountSid, voiceUrl: want.voiceUrl, clients,
    sources: await copySources(tenantId),
    numbers: listed.map(n => ({ sid: n.sid, e164: n.e164, country: countryOf(n.e164), friendlyName: n.friendlyName, voiceUrl: n.voiceUrl, voiceApplicationSid: n.voiceApplicationSid,
      trunkSid: n.trunkSid, target: targetOf(n, want).kind, complete: pointedHere(n, want), fallback: fallbackOf(n), cape: capeNumbers.get(n.e164) ?? null })) });
}
