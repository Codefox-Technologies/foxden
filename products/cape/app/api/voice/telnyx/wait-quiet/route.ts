import { env } from "@/lib/config/env";
import { quietWaitDocument } from "@/lib/driver/telnyx/wait-audio";

export const dynamic = "force-dynamic";

/**
 * Without it Telnyx plays its own waiting music under the ring. Public and unsigned: it takes no input, reads no
 * state and says nothing about any call.
 */
export async function GET() {
  return new Response(quietWaitDocument(env().BASE_URL), {
    headers: { "content-type": "text/xml; charset=utf-8", "cache-control": "public, max-age=3600" },
  });
}
