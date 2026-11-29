import { portalOwnerMark } from "@/lib/portal-brand";

// Read per request: the mark is the client's, set in the CRM after the build.
export const dynamic = "force-dynamic";

/**
 * The portal's browser-tab icon (`layout.tsx`): the client's own mark, served
 * as an image, or a 404 that leaves the tab with the browser's blank icon.
 */
export async function GET() {
  const parts = (await portalOwnerMark())?.match(/^data:(image\/[\w.+-]+);base64,(.+)$/);
  if (!parts) return new Response(null, { status: 404 });
  return new Response(Buffer.from(parts[2]!, "base64"), { headers: { "Content-Type": parts[1]! } });
}
