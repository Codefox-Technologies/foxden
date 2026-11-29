import { getSessionCtx } from "@/lib/auth";
import { subscribe, type RealtimeEvent } from "@/lib/live";

export const dynamic = "force-dynamic";

/**
 * Org-wide realtime stream (SSE). One per client for the whole session. Emits a
 * `message` event carrying `{ topic, id? }` whenever anything in the caller's
 * org changes — a bot event, a calendar sync, a teammate's edit, a chat
 * command; the client refetches the affected slice through the normal authz'd
 * GETs. Payload-light on purpose (see lib/live.ts): the signal names WHAT
 * changed, never the content, so this stream can't leak across a tenant.
 *
 * The viewer's cookie authenticates the stream (EventSource sends cookies on
 * same-origin requests) and the org is resolved once at connect time via
 * getSessionCtx — a subscriber only ever receives its own org's events. A 25s
 * comment heartbeat keeps nginx (60s idle-kill) and browsers from reaping the
 * idle connection; `X-Accel-Buffering: no` disables nginx buffering for this
 * response with no nginx config change.
 */
export async function GET(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return new Response("Unauthorized", { status: 401 });
  const orgId = ctx.orgId;

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      let unsubscribe: (() => void) | undefined;

      const teardown = () => {
        if (closed) return;
        closed = true;
        if (heartbeat) clearInterval(heartbeat);
        unsubscribe?.();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };

      const write = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(enc.encode(chunk));
        } catch {
          // The runtime tore the stream down without an abort (e.g. client
          // vanished) — release the subscription and the heartbeat too.
          teardown();
        }
      };

      const send = (evt: RealtimeEvent) =>
        write(`event: message\ndata: ${JSON.stringify(evt)}\n\n`);

      // `hello` lets the client distinguish "stream open, nothing yet" from
      // "still connecting", and its `onopen`-driven resync catches up on any
      // changes it missed while disconnected.
      write(`event: hello\ndata: {}\n\n`);
      unsubscribe = subscribe(orgId, send);
      heartbeat = setInterval(() => write(`: ping\n\n`), 25_000);
      req.signal.addEventListener("abort", teardown, { once: true });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
