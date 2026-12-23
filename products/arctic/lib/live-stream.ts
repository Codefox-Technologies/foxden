/**
 * The browser retries a stream that drops, but not one that answered a non-200 (a 401 while the cookie
 * rotates, a 502 during a restart): that is CLOSED for good. So a CLOSED stream is rebuilt after a capped
 * backoff. `onOpen` runs on every open: the caller resyncs what it missed there.
 */

/** `EventSource.CLOSED`: Node, the test runner, has no EventSource. */
const CLOSED = 2;

export interface LiveStreamOptions {
  url: string;
  onMessage: (event: MessageEvent) => void;
  onOpen: () => void;
  create?: (url: string) => EventSource;
  baseMs?: number;
  maxMs?: number;
}

/** The returned disposer also cancels a pending retry. */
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
      // CONNECTING: the browser is already retrying.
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
