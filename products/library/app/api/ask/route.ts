import { z } from "zod/v3";
import { readJson } from "@codefox/shared/http/body.ts";
import { ask, MAX_EARLIER, MAX_QUESTION_CHARS, type AskResult } from "@/lib/ask/answer";
import { ASK_WORDS } from "@/lib/ask/limits";
import { askStream } from "@/lib/ask/wire";
import { routeUser, viewerOf } from "@/lib/auth/require";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { getDb } from "@/lib/db/client";
import { unauthorized } from "@/lib/files/http";

/**
 * `earlier` is the earlier questions, never their answers. The answer streams as lines of JSON
 * (lib/ask/wire.ts); while the model works, `{ type: "waiting" }` every 20 s keeps the line alive through
 * a proxy.
 */
export const runtime = "nodejs";

const body = z.object({
  question: z.string().max(MAX_QUESTION_CHARS * 2),
  earlier: z.array(z.string().max(MAX_QUESTION_CHARS * 2)).max(MAX_EARLIER * 4).optional(),
  spaceId: z.string().max(64).nullable().optional(),
});

export async function POST(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return new Response("Bad origin", { status: 403 });
  const user = await routeUser();
  if (!user) return unauthorized();
  const read = await readJson(request, 64_000);
  const input = read.ok ? body.safeParse(read.value) : null;
  if (!input?.success) return Response.json({ error: "Send { question, earlier?, spaceId? }." }, { status: 400 });

  const stream = askStream(async (onReading): Promise<AskResult> => {
    try {
      return await ask(getDb(), viewerOf(user), input.data, { onReading });
    } catch (error) {
      console.error("ask: failed", error instanceof Error ? error.name : "error");
      return { type: "refused", reason: "unavailable", message: ASK_WORDS.unavailable };
    }
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "private, no-store" } });
}
