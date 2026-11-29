/**
 * The client half of the realtime stream (`/api/events`, fed by `lib/live.ts`):
 * an EventSource that stays open for the life of the page.
 *
 * The browser already retries a stream that drops mid-flight. What it does not
 * retry is a stream it has given up on: a non-200 answer (a 401 while the
 * session cookie rotates, a 502 while the app restarts) moves it to CLOSED for
 * good, and the page was left with only the 30s reconciliation poll. Here a
 * CLOSED stream is rebuilt after a capped exponential backoff (1s, 2s, ... 30s),
 * reset once a stream opens. `onOpen` runs on every open, which is where the
 * caller resyncs whatever it missed while the stream was down.
 *
 * Client-safe and dependency-free so it is unit-testable with a fake
 * EventSource.
 */

/** `EventSource.CLOSED`, spelled out because Node (the test runner) has no EventSource. */
const CLOSED = 2;

export interface LiveStreamOptions {
  url: string;
  onMessage: (event: MessageEvent) => void;
  onOpen: () => void;
  /** Injected in tests; the browser's EventSource otherwise. */
  create?: (url: string) => EventSource;
  baseMs?: number;
  maxMs?: number;
}

/** Open the stream; returns the disposer, which also cancels a pending retry. */
export function openLiveStream({
  url,
  onMessage,
  onOpen,
  create = (u) => new EventSource(u),
  baseMs = 1_000,
  maxMs = 30_000,
}: LiveStreamOptions): () => void {
  let es: EventSource | null = null;
  let attempt = 0;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const connect = () => {
    const source = create(url);
    es = source;
    source.addEventListener("message", onMessage);
    source.onopen = () => {
      attempt = 0;
      onOpen();
    };
    source.onerror = () => {
      // CONNECTING means the browser is already retrying; leave it alone.
      if (disposed || source.readyState !== CLOSED) return;
      source.close();
      const delay = Math.min(maxMs, baseMs * 2 ** attempt);
      attempt += 1;
      retry = setTimeout(() => {
        retry = null;
        if (!disposed) connect();
      }, delay);
    };
  };

  connect();
  return () => {
    disposed = true;
    if (retry) clearTimeout(retry);
    es?.close();
  };
}
