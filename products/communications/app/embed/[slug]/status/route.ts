import { getDatabase } from "@/lib/db/client";
import { embedForSlug, instanceOrigin, launcherOf } from "@/lib/embed/settings";
import { statusDocument } from "@/lib/embed/status-frame";

export const dynamic = "force-dynamic";
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export async function GET(_request: Request, context: { params: Promise<{ slug: string }> }): Promise<Response> {
  const { slug } = await context.params;
  const embed = SLUG.test(slug) ? await embedForSlug(getDatabase(), slug) : null;
  if (!embed) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  return new Response(statusDocument({ slug: embed.slug, instanceOrigin: instanceOrigin(), allowedOrigins: embed.settings.allowedOrigins, launcher: launcherOf(embed.appearance) }), {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" },
  });
}
