import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { versionMarkdown } from "@/lib/history/compare";

/**
 * GET /p/<id>/history/download?v=<n>: one doc version's markdown, for a comparison too large to show
 * (§15.4: "download both"). A page the person cannot read, or a version it does not have, is a 404 like
 * any missing page (§7.5); a credential-flagged version cannot leave Library (§16.4).
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await requireActionUser().catch(() => null);
  if (!user) return new Response("Sign in to download this.", { status: 401 });
  const raw = new URL(request.url).searchParams.get("v") ?? "";
  const notFound = () => new Response("That version does not exist, or you cannot open it.", { status: 404 });
  if (!/^\d{1,9}$/.test(raw)) return notFound();
  const file = await versionMarkdown(getDb(), viewerOf(user), (await params).id, Number(raw));
  if (!file.ok && file.reason === "flagged") {
    return new Response("This version holds a credential-shaped value, so it cannot leave Vulpes until the value is removed or a manager releases it.", { status: 403 });
  }
  if (!file.ok) return notFound();
  const name = `${file.title.replace(/[^\p{L}\p{N} ._-]+/gu, "").trim() || "page"} v${file.number}.md`;
  return new Response(file.markdown, {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "content-disposition": `attachment; filename="${name.replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
