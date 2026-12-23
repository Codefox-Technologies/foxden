import { quietWav } from "@/lib/driver/telnyx/wait-audio";

export const dynamic = "force-dynamic";

/** Public, no input. */
export async function GET() {
  const body = quietWav();
  return new Response(body as unknown as BodyInit, {
    headers: { "content-type": "audio/wav", "content-length": String(body.length), "cache-control": "public, max-age=86400, immutable" },
  });
}
