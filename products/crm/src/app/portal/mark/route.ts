import { portalOwnerMark } from "@/lib/portal-brand";

// Read per request: the mark is the client's, set in the CRM after the build.
export const dynamic = "force-dynamic";

/** The client's own mark, or a 404 that leaves the browser's blank icon. */
export async function GET() {
  const parts = (await portalOwnerMark())?.match(/^data:(image\/[\w.+-]+);base64,(.+)$/);
  if (!parts) return new Response(null, { status: 404 });
  return new Response(Buffer.from(parts[2]!, "base64"), { headers: { "Content-Type": parts[1]! } });
}
