import { clientIp } from "@/lib/auth/request-guard";
import { getDb } from "@/lib/db/client";
import { linkMayOpen, openReportLink } from "@/lib/reports/links";
import { LINK_WORDS } from "@/lib/reports/words";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Worked out again for exactly the mail's period when opened. Never kept by a cache; every refusal is plain text
 * that names nothing.
 */
const plain = (words: string, status: number) =>
  new Response(`${words}\n`, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" } });

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  if (!linkMayOpen(clientIp(req) ?? null)) return plain(LINK_WORDS.slow, 429);
  const { token } = await params;
  const opened = await openReportLink(getDb(), token);
  if (opened.kind === "unknown") return plain(LINK_WORDS.unknown, 404);
  if (opened.kind === "ended") return plain(LINK_WORDS.ended, 410);
  return new Response(opened.body, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${opened.filename}"`,
      "cache-control": "no-store",
      "x-robots-tag": "noindex, nofollow",
    },
  });
}
