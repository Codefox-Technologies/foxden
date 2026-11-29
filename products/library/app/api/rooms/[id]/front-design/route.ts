import { revalidatePath } from "next/cache";
import { z } from "zod";
import { actionError } from "@codefox/shared/http/action.ts";
import { readJson } from "@codefox/shared/http/body.ts";
import { MAX_DESIGN_BRIEF } from "@/lib/ask/room-front";
import { ASK_STREAM_HEADERS, askStream } from "@/lib/ask/wire";
import { routeUser, viewerOf } from "@/lib/auth/require";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { getDb } from "@/lib/db/client";
import { unauthorized } from "@/lib/files/http";
import { designFrontPage } from "@/lib/rooms/front-design";

/**
 * POST /api/rooms/:id/front-design: "Design it with AI" (lib/rooms/front-design.ts `designFrontPage`, which asks that
 * the person manages the room before anything else), `{ brief }`, under the asker's own session. It was a server
 * action; it is a route so the answer can be lines of JSON, as Ask's is (lib/ask/wire.ts): `{ type: "waiting" }`
 * every 20 s while the model writes, then `{ type: "made", pageId, dropped, waiting }` or `{ type: "refused", error }`.
 * A page of HTML takes the model up to a few minutes, and the proxy in front of the app reads for 60 s: an action
 * would have been answered 504 while the page was still being written, and saved, behind it.
 */
export const runtime = "nodejs";

const body = z.object({ brief: z.string().max(MAX_DESIGN_BRIEF * 2) });

export type FrontDesignAnswer = { type: "made"; pageId: string; dropped: number; waiting: boolean } | { type: "refused"; error: string };

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  if (!isSameOrigin(request)) return new Response("Bad origin", { status: 403 });
  const user = await routeUser();
  if (!user) return unauthorized();
  const read = await readJson(request, 16_000);
  const input = read.ok ? body.safeParse(read.value) : null;
  if (!input?.success) return Response.json({ error: "Send { brief }." }, { status: 400 });
  const roomId = (await params).id;
  const stream = askStream<FrontDesignAnswer>(async () => {
    try {
      const done = await designFrontPage(getDb(), viewerOf(user), { id: user.id, kind: user.kind }, roomId, { brief: input.data.brief });
      if (!done.ok) return { type: "refused", error: done.message };
      revalidatePath("/rooms");
      revalidatePath(`/rooms/${roomId}`, "layout");
      return { type: "made", pageId: done.pageId, dropped: done.dropped, waiting: done.waiting };
    } catch (err) {
      return { type: "refused", error: actionError(err, "The page was not made.").error ?? "The page was not made." };
    }
  });
  return new Response(stream, { headers: ASK_STREAM_HEADERS });
}
