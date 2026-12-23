import { contentDisposition } from "@codefox/shared/files/serve.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { versionMarkdown } from "@/lib/history/compare";

/**
 * GET /p/<id>/history/download?v=<n|latest>. A page the person cannot read, or a version it does not have,
 * is the same 404; a credential-flagged version cannot leave Library.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await requireActionUser().catch(() => null);
  if (!user) return new Response("Sign in to download this.", { status: 401 });
  const raw = new URL(request.url).searchParams.get("v") ?? "";
  const notFound = () => new Response("That version does not exist, or you cannot open it.", { status: 404 });
  if (raw !== "latest" && !/^\d{1,9}$/.test(raw)) return notFound();
  const file = await versionMarkdown(getDb(), viewerOf(user), (await params).id, raw === "latest" ? raw : Number(raw));
  if (!file.ok && file.reason === "flagged") {
    return new Response("This version holds a credential-shaped value, so it cannot leave Documents until the value is removed or a manager releases it.", { status: 403 });
  }
  if (!file.ok) return notFound();
  const name = `${file.title.replace(/[^\p{L}\p{N} ._-]+/gu, "").trim() || "page"} v${file.number}.md`;
  return new Response(file.markdown, {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "content-disposition": contentDisposition(name),
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
