import { ringbackWav } from "@/lib/driver/twilio/ringback";

export const dynamic = "force-dynamic";

/** One 3 s cycle of the ring the ringback document loops (8 kHz mono, computed once). Public, no input. */
export async function GET() {
  const body = ringbackWav();
  return new Response(body as unknown as BodyInit, {
    headers: { "content-type": "audio/wav", "content-length": String(body.length), "cache-control": "public, max-age=86400, immutable" },
  });
}
