import { z } from "zod/v3";
import { readJson } from "@codefox/shared/http/body.ts";
import { MAX_QUESTION_CHARS } from "@/lib/ask/answer";
import { MAX_CLAIMS } from "@/lib/ask/cite";
import { saveAnswer } from "@/lib/ask/save";
import { routeUser, viewerOf } from "@/lib/auth/require";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { unauthorized } from "@/lib/files/http";

/**
 * POST /api/ask/save (design §13.2; lib/ask/save.ts): one of the asker's own answers, `{ answerId, question, claims }`,
 * saved as a doc in their personal space. Answers `{ pageId, href }`; the same answer saved again answers the same
 * page. Only citations the answer made, with quotes still in their versions, are kept.
 */
export const runtime = "nodejs";

const body = z.object({
  answerId: z.string().min(1).max(64),
  question: z.string().trim().min(1).max(MAX_QUESTION_CHARS),
  claims: z
    .array(z.object({ text: z.string().max(2000), citations: z.array(z.object({ versionId: z.string().max(64), quote: z.string().max(4000) })).max(20) }))
    .max(MAX_CLAIMS),
});

export async function POST(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return new Response("Bad origin", { status: 403 });
  const user = await routeUser();
  if (!user) return unauthorized();
  const read = await readJson(request, 256_000);
  const input = read.ok ? body.safeParse(read.value) : null;
  if (!input?.success) return Response.json({ error: "Send { answerId, question, claims }." }, { status: 400 });
  const saved = await saveAnswer(viewerOf(user), input.data);
  if (!saved.ok) return Response.json({ error: saved.reason, message: saved.message }, { status: saved.reason === "not-found" ? 404 : 409 });
  return Response.json({ pageId: saved.pageId, href: `/p/${saved.pageId}`, replayed: saved.replayed });
}
