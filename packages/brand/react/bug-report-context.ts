/**
 * What the reporter never has to type.
 *
 * The dialog asks one question — "what happened?" — and that only works if
 * everything else is already known. This module is the everything else: the
 * page, the browser, the viewport, the last few API calls and the last few
 * uncaught errors, kept in small ring buffers and read at submit time.
 *
 * **It patches `window.fetch`, and that is the point.** Five products with five
 * different API layers (a typed client, bare `fetch`, server actions, TanStack
 * Query) have exactly one thing in common, and it is `fetch`. Hooking each
 * product's own client would be five integrations that each drift; hooking the
 * one call they all bottom out in is one. The patch is pass-through — it
 * records around the original and returns the original's promise untouched —
 * installs once per document, and every line of it is inside a try/catch,
 * because a telemetry buffer must never be able to break a request.
 *
 * No JSX, no React, no framework: `BugReportButton` calls `install()` when the
 * shell mounts, which is early enough to catch everything a reporter would
 * think to report, and nothing else has to be wired.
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

/** Marks the document so a second mount (or a second product bundle on the
 *  same origin) does not wrap `fetch` twice and record every call twice. */
const INSTALLED = "__fxbugTracking";

function push<T>(buffer: T[], value: T, max: number): void {
  buffer.push(value);
  if (buffer.length > max) buffer.shift();
}

/** Path only, and never the query string: ids, tokens and search terms live
 *  there, and this travels into a tracker read by more people than the page. */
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

/**
 * Start recording. Idempotent, and safe to call from a component body.
 *
 * Returns silently outside a browser (a server render, a test with no DOM) so
 * a caller does not need to guard it.
 */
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
        // A transport failure is the most interesting kind, and it has no
        // status — 0 is what a client sees for "never reached the server".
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
    // Our own intake would otherwise be the most recent call on every report,
    // and it is the one call that cannot be the cause of anything.
    if (path.startsWith("/api/bug-report")) return;
    push(requests, { method: method.slice(0, 10), path, status, durationMs }, MAX_REQUESTS);
  } catch {
    // Recording is best-effort by construction; the request already succeeded.
  }
}

/**
 * Read the buffers at submit time.
 *
 * `route` is the product's own name for the screen ("Deals", "Meetings") —
 * the page URL says where in a URL space you were, and this says where in the
 * product, which is the half a triager can act on.
 *
 * `release` is read from a `<meta name="fxbug-release">` tag if the product
 * publishes one. A meta tag rather than a prop because the build sha is
 * something a product's layout already knows how to emit and a sidebar
 * component does not.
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
