// A product served under a path of a shared origin. `NEXT_PUBLIC_BASE_PATH=/meet` at build time sets Next's
// `basePath`; unset, every function here is the identity.
// Next prefixes what it owns (Link, router, redirect(), assets), but not a root-relative `fetch`, `EventSource`,
// `<a href>` or `window.location`, and `new URL("/x", base)` drops the base's path: use these for those.
// Dependency-free.

/** "/meet" or "" (never a trailing slash). The literal `process.env.NEXT_PUBLIC_BASE_PATH` is what Next inlines. */
function basePathFromEnv(): string {
  return normalizeBasePath(process.env.NEXT_PUBLIC_BASE_PATH);
}

export const BASE_PATH: string = basePathFromEnv();

export function normalizeBasePath(raw: string | undefined): string {
  const v = (raw ?? "").trim().replace(/\/+$/, "");
  if (!v) return "";
  if (!/^\/[A-Za-z0-9._~\-/]*$/.test(v) || v.includes("//")) throw new Error(`NEXT_PUBLIC_BASE_PATH must look like /meet, got "${raw}"`);
  return v;
}

/** A root-relative path on this app, prefixed once. Anything else comes back unchanged. */
export function withBasePath(path: string, base: string = BASE_PATH): string {
  if (!base || !path.startsWith("/") || path.startsWith("//")) return path;
  if (path === base || path.startsWith(`${base}/`) || path.startsWith(`${base}?`) || path.startsWith(`${base}#`)) return path;
  return `${base}${path}`;
}

/** The path with this app's base taken off (for a raw pathname read from `location`). */
export function withoutBasePath(path: string, base: string = BASE_PATH): string {
  if (!base) return path;
  if (path === base) return "/";
  return path.startsWith(`${base}/`) ? path.slice(base.length) : path;
}

/**
 * Keeps the base's own path: `urlOn("https://h/sign", "/login")` is https://h/sign/login, where `new URL` gives
 * https://h/login. An absolute `path` is returned as is.
 */
export function urlOn(base: string, path: string): URL {
  if (!path.startsWith("/") || path.startsWith("//")) return new URL(path, base);
  const b = new URL(base);
  const prefix = b.pathname.replace(/\/+$/, "");
  return new URL(`${prefix}${path}`, b.origin);
}

/**
 * In the browser, prefix root-relative URLs given to `fetch`, `EventSource`, `XMLHttpRequest` and
 * `navigator.sendBeacon`: shared components cannot know where their product is mounted. Call it from
 * `instrumentation-client.ts`, which runs before hydration.
 */
export function installBasePathShim(base: string = BASE_PATH): void {
  if (!base || typeof window === "undefined") return;
  const w = window as Window & { __fxBasePath?: string };
  if (w.__fxBasePath) return;
  w.__fxBasePath = base;
  const fix = (u: unknown) => (typeof u === "string" ? withBasePath(u, base) : u);

  const nativeFetch = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    nativeFetch(typeof input === "string" ? withBasePath(input, base) : input, init)) as typeof fetch;

  if (typeof window.EventSource === "function") {
    const Native = window.EventSource;
    const Patched = function (this: unknown, url: string | URL, init?: EventSourceInit) {
      return new Native(fix(url) as string | URL, init);
    } as unknown as typeof EventSource;
    Patched.prototype = Native.prototype;
    Object.assign(Patched, { CONNECTING: Native.CONNECTING, OPEN: Native.OPEN, CLOSED: Native.CLOSED });
    window.EventSource = Patched;
  }

  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
    return (open as (...a: unknown[]) => void).call(this, method, fix(url), ...rest);
  } as typeof XMLHttpRequest.prototype.open;

  if (typeof navigator.sendBeacon === "function") {
    const beacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (url: string | URL, data?: BodyInit | null) => beacon(fix(url) as string | URL, data);
  }
}
