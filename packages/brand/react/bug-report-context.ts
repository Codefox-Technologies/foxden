/**
 * What the reporter never has to type, kept in small ring buffers and read at submit. It patches `window.fetch`,
 * the one call every product's API layer ends in. The patch is pass-through: it returns the original promise
 * untouched, installs once per document, and every line is inside a try/catch, because telemetry must never break
 * a request.
 */

export interface TrackedRequest {
  method: string;
  path: string;
  status: number;
  durationMs: number | null;
}

export interface TrackedError {
  kind: "error" | "unhandledrejection";
  message: string;
}

export interface BugReportContext {
  pageUrl: string | null;
  route: string | null;
  userAgent: string | null;
  viewport: string | null;
  release: string | null;
  requests: TrackedRequest[];
  errors: TrackedError[];
  capturedAt: string;
}

/** Ten requests is the last few seconds of a page; more is a log. */
const MAX_REQUESTS = 10;
const MAX_ERRORS = 5;
/** One line each. A stack belongs in the server's logs, not in a ticket body. */
const MAX_MESSAGE = 300;

const requests: TrackedRequest[] = [];
const errors: TrackedError[] = [];

/** So a second mount (or a second product bundle on the same origin) does not wrap `fetch` twice. */
const INSTALLED = "__fxbugTracking";

function push<T>(buffer: T[], value: T, max: number): void {
  buffer.push(value);
  if (buffer.length > max) buffer.shift();
}

/**
 * Path only, never the query string: ids, tokens and search terms live there, and this travels into a tracker with
 * wider readers.
 */
function pathOf(input: string): string {
  try {
    return new URL(input, window.location.origin).pathname || "/";
  } catch {
    return (input.split(/[?#]/)[0] || "/").slice(0, 300);
  }
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

/** Idempotent, and safe to call from a component body. Returns silently outside a browser. */
export function installBugReportTracking(): void {
  if (typeof window === "undefined") return;
  const w = window as unknown as Record<string, unknown>;
  if (w[INSTALLED]) return;
  w[INSTALLED] = true;

  try {
    const original = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const startedAt = Date.now();
      try {
        const response = await original(input, init);
        record(input, init, response.status, Date.now() - startedAt);
        return response;
      } catch (err) {
        // A transport failure has no status: 0 is "never reached the server".
        record(input, init, 0, Date.now() - startedAt);
        throw err;
      }
    };
  } catch {
    // A locked-down `fetch` property. Errors below are still worth having.
  }

  window.addEventListener("error", (event) => {
    push(
      errors,
      { kind: "error", message: String(event.message || "Unknown error").slice(0, MAX_MESSAGE) },
      MAX_ERRORS,
    );
  });

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    const message = reason instanceof Error ? reason.message : String(reason);
    push(errors, { kind: "unhandledrejection", message: message.slice(0, MAX_MESSAGE) }, MAX_ERRORS);
  });
}

function record(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  status: number,
  durationMs: number,
): void {
  try {
    const method = (
      init?.method ??
      (typeof input === "object" && "method" in input ? input.method : "GET") ??
      "GET"
    ).toUpperCase();
    const path = pathOf(urlOf(input));
    // Our own intake would otherwise be the most recent call on every report.
    if (path.startsWith("/api/bug-report")) return;
    push(requests, { method: method.slice(0, 10), path, status, durationMs }, MAX_REQUESTS);
  } catch {
    // Recording is best-effort by construction; the request already succeeded.
  }
}

/**
 * `route` is the product's own name for the screen. `release` is read from a `<meta name="fxbug-release">` tag if
 * the product publishes one.
 */
export function collectBugReportContext(route?: string | null): BugReportContext {
  const capturedAt = new Date().toISOString();
  if (typeof window === "undefined") {
    return {
      pageUrl: null,
      route: route ?? null,
      userAgent: null,
      viewport: null,
      release: null,
      requests: [],
      errors: [],
      capturedAt,
    };
  }
  const release = document
    .querySelector('meta[name="fxbug-release"]')
    ?.getAttribute("content");
  return {
    pageUrl: window.location.href.slice(0, 2000),
    route: route ?? null,
    userAgent: navigator.userAgent.slice(0, 500),
    viewport: `${window.innerWidth}x${window.innerHeight}`,
    release: release ? release.slice(0, 120) : null,
    requests: [...requests],
    errors: [...errors],
    capturedAt,
  };
}
