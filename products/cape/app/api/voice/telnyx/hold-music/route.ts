import { env } from "@/lib/config/env";
import { holdMusicDocument } from "@/lib/driver/telnyx/hold-audio";

export const dynamic = "force-dynamic";

/** Public and unsigned: it takes no input, reads no state and says nothing about any call. */
export async function GET() {
  return new Response(holdMusicDocument(env().BASE_URL), {
    headers: { "content-type": "text/xml; charset=utf-8", "cache-control": "public, max-age=3600" },
  });
}
