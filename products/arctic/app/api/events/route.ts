import { getSessionCtx } from "@/lib/auth";
import { subscribe, type RealtimeEvent } from "@/lib/live";

export const dynamic = "force-dynamic";

/**
 * The org's realtime stream (SSE). It carries `{ topic, id? }` only, never content, so it cannot leak what a
 * viewer may not read; the client refetches through the authorized GETs. The org is resolved once, at connect.
 * The 25s heartbeat keeps nginx (60s idle limit) from closing the stream; `X-Accel-Buffering: no` turns off
 * its buffering.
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
          // The runtime can tear the stream down without an abort, so release the subscription and heartbeat here too.
          teardown();
        }
      };

      const send = (evt: RealtimeEvent) =>
        write(`event: message\ndata: ${JSON.stringify(evt)}\n\n`);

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
