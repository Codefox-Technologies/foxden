/**
 * The headers an artifact's frame is served with, and the policy the page around it holds.
 * The frame is `sandbox allow-scripts allow-forms`: an opaque origin with no cookies, storage, popups or
 * top navigation, and a policy that denies every network channel. `allow-forms` lets a form run its own
 * handlers (without it two engines of three drop the submission first), but `form-action 'none'` sends it
 * nowhere. In static mode scripts and forms are off too.
 * With scripts on there are two policies and a browser must pass both. The first refuses every address a
 * script could be loaded from. The second, `script-src-elem 'nonce-<N>'`, refuses a `javascript:` address,
 * through which WebKit let a page replace itself. The nonce is no secret from the page and need not be.
 * Never `'strict-dynamic'` in either: it let a page load script from any site.
 * A sandboxed frame may navigate itself and the Navigation API does not fire in an opaque origin, so the
 * embedding page's `frame-src` is what stops it, before a request leaves.
 * Whoever changes this file, inline.ts, runtime.ts, the frame's routes or ArtifactFrame.tsx runs
 * `scripts/seal-probe.ts` and pastes its table in the pull request.
 */
import type { FrameBase, FrameMode } from "@/lib/db/schema";

export interface FrameOrigins {
  /** BASE_URL's origin: members' frames and media (`/_f/`, `/_m/`). */
  app: string;
  /** The rooms' origin (BASE_URL's when there is none): outsiders' (`/r/_f/`, `/r/_m/`). */
  rooms: string;
}

/** Where a base's frames and media are served. */
export const framePath = (base: FrameBase) => (base === "app" ? "/_f/" : "/r/_f/");
export const mediaPath = (base: FrameBase) => (base === "app" ? "/_m/" : "/r/_m/");
export const baseOrigin = (o: FrameOrigins, base: FrameBase) => (base === "app" ? o.app : o.rooms);

/**
 * The frame is served as its folder's `index.html`, so an address the page builds for itself resolves to a
 * path under the frame's token, where the version's media are served by name (folder.ts).
 */
export const frameFolder = (o: FrameOrigins, base: FrameBase, token: string) => `${baseOrigin(o, base)}${framePath(base)}${token}/`;
export const frameSrc = (o: FrameOrigins, base: FrameBase, token: string) => `${frameFolder(o, base, token)}index.html`;

const unique = (xs: string[]) => [...new Set(xs)];

/** Every feature a page can ask the browser for, denied (`Permissions-Policy`), but full screen. */
const DENIED_FEATURES = [
  "accelerometer",
  "attribution-reporting",
  "bluetooth",
  "browsing-topics",
  "camera",
  "clipboard-read",
  "clipboard-write",
  "display-capture",
  "encrypted-media",
  "geolocation",
  "gyroscope",
  "hid",
  "identity-credentials-get",
  "idle-detection",
  "local-fonts",
  "magnetometer",
  "microphone",
  "midi",
  "payment",
  "picture-in-picture",
  "publickey-credentials-create",
  "publickey-credentials-get",
  "screen-wake-lock",
  "serial",
  "usb",
  "xr-spatial-tracking",
] as const;

/**
 * `folder` is the frame's own (`frameFolder`): besides the media path, the one path a picture, a film or
 * sound may come from. No script, stylesheet, font or `fetch` may.
 */
export function frameCsp(o: FrameOrigins, base: FrameBase, mode: FrameMode, folder: string | null = null): string {
  const media = `${baseOrigin(o, base)}${mediaPath(base)}`;
  const own = folder ? ` ${folder}` : "";
  return [
    "default-src 'none'",
    mode === "scripts" ? "script-src 'unsafe-inline'" : "script-src 'none'",
    "style-src 'unsafe-inline'",
    `img-src data: blob: ${media}${own}`,
    "font-src data:",
    `media-src ${media}${own} blob:`,
    "connect-src 'none'",
    "frame-src 'none'",
    "child-src 'none'",
    "worker-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    `frame-ancestors ${unique([o.app, o.rooms]).join(" ")}`,
    mode === "scripts" ? "sandbox allow-scripts allow-forms" : "sandbox",
  ].join("; ");
}

/** The second policy of a frame with scripts on: a script element runs only with this answer's nonce. */
export const scriptNoncePolicy = (nonce: string) => `script-src-elem 'nonce-${nonce}'`;

/** `nonce` is this answer's own; null with scripts off. */
export function frameHeaders(o: FrameOrigins, base: FrameBase, mode: FrameMode, nonce: string | null, folder: string | null = null): Record<string, string> {
  if (mode === "scripts" && !nonce) throw new Error("a frame with scripts on is served with a nonce");
  return {
    "content-type": "text/html; charset=utf-8",
    // Two policies in one header, a comma between them.
    "content-security-policy": mode === "scripts" ? `${frameCsp(o, base, mode, folder)}, ${scriptNoncePolicy(nonce!)}` : frameCsp(o, base, mode, folder),
    "x-dns-prefetch-control": "off",
    "referrer-policy": "no-referrer",
    "permissions-policy": [...DENIED_FEATURES.map((f) => `${f}=()`), "fullscreen=(self)"].join(", "),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
}

/** The `sandbox` attribute the page gives the iframe: the same as the header's. */
export const sandboxAttribute = (mode: FrameMode) => (mode === "scripts" ? "allow-scripts allow-forms" : "");

/**
 * `*`, not the default (the frame's src): a sandboxed frame's origin is opaque and Firefox matches it to
 * no src. The frame may hold no frames of its own, so it reaches no one else.
 */
export const allowAttribute = "fullscreen *";

/**
 * The page's own policy, a `<meta http-equiv>` put in its head before it draws a frame. Frame URLs carry a
 * single-use token, so a frame navigating to another is answered 404 and torn down.
 */
export function frameGuardPolicy(o: FrameOrigins): string {
  return `frame-src ${unique([`${o.app}${framePath("app")}`, `${o.rooms}${framePath("rooms")}`]).join(" ")}`;
}
