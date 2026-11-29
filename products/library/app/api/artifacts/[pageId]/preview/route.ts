import { routeUser, viewerOf } from "@/lib/auth/require";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { getDb } from "@/lib/db/client";
import { artifactSettings } from "@/lib/config/env";
import { crossOrigin, unauthorized } from "@/lib/files/http";
import { memberFrame } from "@/lib/artifacts/frames";
import { baseParam, readBody } from "@/lib/artifacts/http";

/**
 * POST /api/artifacts/<pageId>/preview?base=<version|none>: a frame for the editor's unsaved source, with
 * the base version's files (lib/artifacts/frames.ts). The body is the HTML. Nothing is saved.
 */
export const runtime = "nodejs";

export async function POST(request: Request, { params }: { params: Promise<{ pageId: string }> }): Promise<Response> {
  if (!isSameOrigin(request)) return crossOrigin();
  const user = await routeUser();
  if (!user) return unauthorized();
  const base = baseParam(new URL(request.url).searchParams.get("base"));
  if (base === undefined) return Response.json({ error: "invalid-argument", message: 'Send base: the version whose files the draft uses, or "none".' }, { status: 400 });
  const body = await readBody(request, artifactSettings().maxBytes);
  if (body === "too-large") return Response.json({ error: "too-large", message: "That draft is larger than an artifact may be." }, { status: 413 });
  const frame = await memberFrame(getDb(), viewerOf(user), (await params).pageId, { draft: body.toString("utf8"), baseVersion: base });
  if (!frame.ok) return Response.json({ error: frame.reason, message: frame.message }, { status: frame.reason === "not-found" ? 404 : frame.reason === "forbidden" ? 403 : 413 });
  return Response.json({ src: frame.src, token: frame.token, mode: frame.mode });
}
