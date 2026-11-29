import { getDatabase } from "@/lib/db/client";
import { embedForSlug } from "@/lib/embed/settings";

export const dynamic = "force-dynamic";

const IMAGE = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/;

// The inbox's mark as a plain image URL. Settings store it as a data: URL, which the chat can draw directly but
// Gmail and Outlook strip from email, so reply emails point here instead. SVG is not served: mail clients do not
// render it, and an image endpoint has no business returning a scriptable document.
export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }): Promise<Response> {
  const { slug } = await params;
  const mark = (await embedForSlug(getDatabase(), slug))?.appearance.markImage ?? null;
  const match = mark ? IMAGE.exec(mark) : null;
  if (!match) return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  const bytes = Buffer.from(match[2]!, "base64");
  return new Response(bytes, {
    headers: {
      "content-type": match[1]!,
      "content-length": String(bytes.length),
      // Emails name the settings revision in the query string, so a changed mark is a new URL.
      "cache-control": "public, max-age=86400",
      "x-content-type-options": "nosniff",
    },
  });
}
