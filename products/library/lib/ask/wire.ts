/**
 * POST /api/ask's lines of JSON, as the route writes them and the Ask panel reads them: first
 * `{ type: "reading", pages, flagged }` once the pages are known, then the answer, "nothing" or a refusal
 * (lib/ask/answer.ts's `AskResult`). The model can take minutes (a call and its retry wait up to five each,
 * lib/ai/complete.ts), so while it works the route writes `{ type: "waiting" }` every {@link ASK_WAITING_MS}: a proxy
 * between them (nginx reads for 60 s unless told otherwise) never takes the quiet for a dead line, and the panel reads
 * past it.
 *
 * A page written by AI answers the same way (a first draft, POST /api/pages/:id/draft; a room's front page,
 * POST /api/rooms/:id/front-design): one line, after as many waiting lines as its writing took. Neither is under
 * /api/ask's own proxy rule, so without them nginx would end a page of more than a minute's writing with a 504.
 */
import type { LinkEnd } from "@/lib/links/queries";
import type { AskResult } from "./answer";

/** How often the route says it is still waiting: well inside any proxy's patience. */
export const ASK_WAITING_MS = 20_000;

export type AskReading = { pages: LinkEnd[]; flagged: LinkEnd[] };

/**
 * The headers of a route that answers this way. `x-accel-buffering: no` tells nginx to hand each line on as it is
 * written: only /api/ask has a proxy rule of its own that says so, and a draft's or a front page's lines were held in
 * the proxy's buffer until the answer ended, so the browser heard nothing while the model wrote.
 */
export const ASK_STREAM_HEADERS = { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "private, no-store", "x-accel-buffering": "no" } as const;

/** The route's answer: what `run` hears and answers, a line each, and a waiting line every `everyMs` until it answers. */
export function askStream<T = AskResult>(run: (onReading: (reading: AskReading) => void) => Promise<T>, everyMs = ASK_WAITING_MS): ReadableStream<Uint8Array<ArrayBuffer>> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    async start(controller) {
      // A reader who has gone (they left the page) is not an error: the ask is still finished and logged.
      let gone = false;
      const send = (event: unknown) => {
        if (gone) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          gone = true;
        }
      };
      const waiting = setInterval(() => send({ type: "waiting" }), everyMs);
      // The answer, a refusal as much as a page, is the last line: the waiting stops and the response ends with it, at
      // once, whatever `run` still has to tidy. One that throws ends the response too (the reader hears no answer and
      // says its own), never a line left open with nothing more to come.
      try {
        send(await run((reading) => send({ type: "reading", ...reading })));
      } finally {
        clearInterval(waiting);
        if (!gone) controller.close();
      }
    },
  });
}

/** The panel's reader: hears the pages being read, reads past a waiting line, and answers the last other line (`fallback` when none came). */
export async function readAskStream<T = AskResult>(body: ReadableStream<Uint8Array<ArrayBuffer>>, onReading: (reading: AskReading) => void, fallback: T): Promise<T> {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = "";
  let result = fallback;
  for (;;) {
    const { done, value } = await reader.read();
    if (value) buffered += value;
    let nl: number;
    while ((nl = buffered.indexOf("\n")) !== -1) {
      const line = buffered.slice(0, nl);
      buffered = buffered.slice(nl + 1);
      if (!line.trim()) continue;
      const event = JSON.parse(line) as { type: string } & Record<string, unknown>;
      if (event.type === "reading") onReading({ pages: event.pages as LinkEnd[], flagged: event.flagged as LinkEnd[] });
      else if (event.type !== "waiting") result = event as unknown as T;
    }
    if (done) return result;
  }
}
