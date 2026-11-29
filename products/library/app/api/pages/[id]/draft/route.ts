import { z } from "zod";
import { readJson } from "@codefox/shared/http/body.ts";
import { draft, MAX_BRIEF_CHARS, type DraftResult } from "@/lib/ask/draft";
import { ASK_WORDS } from "@/lib/ask/limits";
import { ASK_STREAM_HEADERS, askStream } from "@/lib/ask/wire";
import { routeUser, viewerOf } from "@/lib/auth/require";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { getDb } from "@/lib/db/client";
import { unauthorized } from "@/lib/files/http";

/**
 * POST /api/pages/:id/draft (lib/ask/draft.ts): `{ brief }`, under the asker's own session, answered with the
 * draft's Markdown or a refusal in words. It writes nothing: the editor that asked puts the draft in the page.
 *
 * The answer is lines of JSON, as Ask's is (lib/ask/wire.ts): `{ type: "waiting" }` every 20 s while the model
 * writes, then the one answer. A long page takes the model more than a minute, and the proxy in front of this route
 * reads for 60 s: without the waiting lines it would answer 504 for a draft that was still being written.
 */
export const runtime = "nodejs";

const body = z.object({ brief: z.string().max(MAX_BRIEF_CHARS * 2) });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  if (!isSameOrigin(request)) return new Response("Bad origin", { status: 403 });
  const user = await routeUser();
  if (!user) return unauthorized();
  const read = await readJson(request, 16_000);
  const input = read.ok ? body.safeParse(read.value) : null;
  if (!input?.success) return Response.json({ error: "Send { brief }." }, { status: 400 });
  const pageId = (await params).id;
  const stream = askStream<DraftResult>(async () => {
    try {
      return await draft(getDb(), viewerOf(user), { pageId, brief: input.data.brief });
    } catch (error) {
      console.error("draft: failed", error instanceof Error ? error.name : "error");
      return { type: "refused", reason: "unavailable", message: ASK_WORDS.unavailable };
    }
  });
  return new Response(stream, { headers: ASK_STREAM_HEADERS });
}
