import { cookies } from "next/headers";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { admittedByFeed } from "@/lib/access/feed";
import { actorFromSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { liveRuntime, liveStopping } from "@/lib/live/runtime";

export const dynamic = "force-dynamic";

/**
 * Every stream is sent with `Connection: close`, so when it ends (a stop signal,
 * lib/live/runtime.ts) its socket ends too and the server can exit at once.
 */
const SSE = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-store, no-transform",
  "x-accel-buffering": "no",
  connection: "close",
};

/**
 * Every event is authorised for this subscriber before it is written. After a stop signal the answer is an
 * empty stream that says "retry": a non-200 would make the browser give up on live updates until a reload.
 */
export async function GET(req: Request): Promise<Response> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const actor = token ? await actorFromSessionToken(token) : null;
  // The access feed's admission, as every other ui surface takes it through currentActor.
  if (!token || !actor || !(await admittedByFeed(actor.principal.id, actor.principal.kind))) return Response.json({ error: { code: "unauthenticated", message: "Sign in first." } }, { status: 401 });
  if (liveStopping()) return new Response("retry: 3000\n\n", { headers: SSE });
  const body = liveRuntime().hub.open({
    sessionHash: sha256Hex(token),
    principalId: actor.principal.id,
    workspaceId: actor.principal.workspaceId,
    // A page shown again opens a new stream from its last cursor (lib/ui/live.ts); the browser's own reconnect sends the header.
    lastEventId: req.headers.get("last-event-id") ?? new URL(req.url).searchParams.get("cursor"),
    signal: req.signal,
  });
  return new Response(body, { headers: SSE });
}
