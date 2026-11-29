import { z } from "zod/v3";
import { json, readBody, requireRole } from "@/lib/admin/http";
import { env } from "@/lib/config/env";
import { sql } from "@/lib/db/client";
import { FALLBACK_BIN_URL, fallbackBinDocument, hangupBinDocument } from "@/lib/driver/twilio/fallback-bin";
import { applyTwilioFallback, capeWebhooks, fallbackUrlProblem, readTwilioFallback, saveTwilioFallback, setupUnsupported, twilioRefusal, twilioSetupClient } from "@/lib/provider";

export const dynamic = "force-dynamic";

const body = z.object({ url: z.string().trim().max(200), hangupBinUrl: z.string().trim().max(200).optional() }).strict();

/**
 * The outage message on a Twilio install (`lib/provider/twilio/fallback.ts`), as Settings → Provider walks it.
 * GET: the saved Bin URL and Bin 1's document; with `?hangupBinUrl=` (Bin 1's URL as pasted), Bin 2's document built
 * for it, or a 422 when it is not a TwiML Bin URL. Read only, nothing sent to Twilio.
 */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const e = env();
  const unsupported = setupUnsupported(e, "twilio");
  if (unsupported) return unsupported;
  const hangupBinUrl = new URL(req.url).searchParams.get("hangupBinUrl")?.trim() || null;
  if (hangupBinUrl !== null && !FALLBACK_BIN_URL.test(hangupBinUrl)) return json({ code: "fallback_bin_url_invalid", field: "hangupBinUrl" }, 422);
  return json({ url: await readTwilioFallback(), hangupBin: hangupBinDocument(),
    fallbackBin: hangupBinUrl ? fallbackBinDocument({ baseUrl: e.BASE_URL, hangupBinUrl }) : null });
}

/**
 * Save Bin 2's URL and set it as the voice fallback of every number Cape answers on, each read back from Twilio
 * (`pointTwilioNumber`, the attach path). Saved first, so a number attached later gets it even when one here did not
 * read back. Access-logged.
 */
export async function PUT(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const e = env();
  const unsupported = setupUnsupported(e, "twilio");
  if (unsupported) return unsupported;
  const input = await readBody(req, body);
  if (input instanceof Response) return input;
  const problem = fallbackUrlProblem(input.url, input.hangupBinUrl);
  if (problem) return json(problem, 422);
  const setup = twilioSetupClient(e);
  if (!setup) return json({ code: "twilio_not_configured" }, 409);
  await saveTwilioFallback({ userId: user.id, req }, input.url);
  const ours = (await sql<{ e164: string }[]>`SELECT e164 FROM numbers WHERE driver = 'twilio' ORDER BY e164`).map(n => n.e164);
  try {
    const numbers = await applyTwilioFallback(setup.client, { ...capeWebhooks(e.BASE_URL), fallbackUrl: input.url }, ours);
    return json({ url: input.url, numbers });
  } catch (error) { const refused = twilioRefusal(error); if (refused) return refused; throw error; }
}
