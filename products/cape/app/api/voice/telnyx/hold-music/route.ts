import { env } from "@/lib/config/env";
import { holdMusicDocument } from "@/lib/driver/telnyx/hold-audio";

export const dynamic = "force-dynamic";

/**
 * Slice 4: the `HoldUrl` a Telnyx participant hold names (`HoldMethod=GET`) —
 * a TeXML document looping our hold WAV. Public under the Funnel's
 * `/api/voice` prefix like the probe tone: it takes no input, reads no state
 * and says nothing about any call, so it needs no signature.
 */
export async function GET() {
  return new Response(holdMusicDocument(env().BASE_URL), {
    headers: { "content-type": "text/xml; charset=utf-8", "cache-control": "public, max-age=3600" },
  });
}
