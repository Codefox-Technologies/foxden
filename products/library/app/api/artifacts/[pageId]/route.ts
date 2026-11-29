import { routeUser, viewerOf } from "@/lib/auth/require";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { artifactSettings } from "@/lib/config/env";
import { crossOrigin, unauthorized } from "@/lib/files/http";
import { artifactRefused, baseParam, readBody } from "@/lib/artifacts/http";
import { saveArtifact } from "@/lib/artifacts/write";
import { unpackArtifact } from "@/lib/artifacts/zip";

/**
 * POST /api/artifacts/<pageId>?base=<version|none>: an artifact page's next version, from the editor (its
 * source) or an upload (one HTML file, or a zip with an index.html and the files it uses). The answer
 * says what the save read, and what it will drop when the artifact is served (lib/artifacts/write.ts).
 */
export const runtime = "nodejs";

export async function POST(request: Request, { params }: { params: Promise<{ pageId: string }> }): Promise<Response> {
  if (!isSameOrigin(request)) return crossOrigin();
  const user = await routeUser();
  if (!user) return unauthorized();
  const base = baseParam(new URL(request.url).searchParams.get("base"));
  if (base === undefined) return Response.json({ error: "invalid-argument", message: 'Send base: the version this replaces, or "none" for a page with no version yet.' }, { status: 400 });
  const limits = artifactSettings();
  const body = await readBody(request, limits.maxBytes);
  if (body === "too-large") return artifactRefused({ ok: false, reason: "too-large", message: `An artifact holds at most ${Math.floor(limits.maxBytes / (1024 * 1024))} MB.` });
  const unpacked = await unpackArtifact(body, limits);
  if ("ok" in unpacked) return artifactRefused(unpacked);
  const viewer = viewerOf(user);
  const saved = await saveArtifact({
    actor: { id: user.id, kind: user.kind },
    viewer,
    target: { pageId: (await params).pageId, baseVersion: base },
    html: unpacked.html,
    files: unpacked.files,
    whole: unpacked.whole,
    channel: "editor",
  });
  if (!saved.ok) return artifactRefused(saved);
  return Response.json(saved, { status: 201 });
}
