import { env } from "@/lib/config/env";
import { ringbackDocument } from "@/lib/driver/twilio/ringback";

export const dynamic = "force-dynamic";

/**
 * The `waitUrl` an outbound call's agent leg names (`waitMethod=GET`): a TwiML document looping the South African ring
 * while the callee's phone connects (`lib/driver/twilio/ringback.ts`). Public, like Telnyx's hold music: it takes no
 * input, reads no state and says nothing about any call, so it needs no signature.
 */
export async function GET() {
  return new Response(ringbackDocument(env().BASE_URL), {
    headers: { "content-type": "text/xml; charset=utf-8", "cache-control": "public, max-age=3600" },
  });
}
