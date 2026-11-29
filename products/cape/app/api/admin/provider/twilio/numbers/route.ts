import { json, requireRole, theTenant } from "@/lib/admin/http";
import { env } from "@/lib/config/env";
import { capeWebhooks, fallbackOf, listTwilioNumbers, numberTargets, pointedHere, setupUnsupported, targetOf, twilioRefusal, twilioSetupClient } from "@/lib/provider";

export const dynamic = "force-dynamic";

/**
 * The Twilio account's numbers (the instance's own `TWILIO_*` credentials) —
 * each pointed at this Cape, free, or pointed somewhere else — beside the
 * `numbers` row Cape keeps for it, its voice fallback, and the clients a new one
 * can route to. Read-only: the twin of `../../numbers/route.ts` for Telnyx.
 * `complete`: pointed here with Cape's status callback too (without it every
 * hang-up waits out its deadline; Re-check sets it).
 */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const e = env();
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
    numbers: listed.map(n => ({ sid: n.sid, e164: n.e164, friendlyName: n.friendlyName, voiceUrl: n.voiceUrl, voiceApplicationSid: n.voiceApplicationSid,
      trunkSid: n.trunkSid, target: targetOf(n, want).kind, complete: pointedHere(n, want), fallback: fallbackOf(n), cape: capeNumbers.get(n.e164) ?? null })) });
}
