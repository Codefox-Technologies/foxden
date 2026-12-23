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
 * `designFrontPage` asks that the person manages the room before anything else. A route, not a server
 * action, so `{ type: "waiting" }` lines every 20 s keep the proxy, which reads for 60 s, from answering
 * 504 while the page is written.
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
