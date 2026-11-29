/**
 * The headers an artifact's frame is served with, and the policy the page around it holds (design §10,
 * §16). Pure: the origins come in, so `csp.test.ts` can pin every header exactly.
 *
 * The frame: `sandbox allow-scripts allow-forms` (the iframe attribute says it too), so it runs in an
 * opaque origin with no cookies, storage, popups or top navigation, and a policy that denies every
 * network channel a page has: no connect, no frames, no workers, no `<base>`, images and fonts only as
 * `data:` (or `blob:`), and large media only from this frame's own media path. A form may run its own
 * handlers (a sealed frame without `allow-forms` drops the submission before they are called, in two
 * engines of three) and may be sent nowhere: `form-action 'none'`, and inline.ts takes every target out.
 * In static mode (a version flagged for trying to leave its frame) scripts and forms are off as well.
 *
 * With scripts on, the header holds a second policy beside the first: `script-src-elem 'nonce-<N>'`,
 * `N` new on every answer. A browser must pass both. The first is what refuses every address a script
 * could be loaded from, and stays whole. The second admits a script element only with the nonce, which
 * inline.ts gives every script the served page holds and the runtime gives each one the page's own
 * script adds: so a `javascript:` address, which is checked as a script element and can carry no nonce,
 * is refused, and a page cannot replace itself through one (WebKit let it). The nonce is no secret from
 * the page and need not be: on a script from another site the first policy still refuses it. Never
 * `'strict-dynamic'` in either: it let a page load script from any site. Every browser feature is denied
 * but full screen, so a film's own full screen button works: the browser grants it only on a press and
 * shows its own way out, and a page drawn over the screen still has no channel to send what is typed.
 *
 * The page around it: `frame-src` limited to the frame paths. A sandboxed frame may navigate itself,
 * and no browser's Navigation API fires inside an opaque origin (the spike), so the
 * embedding page's own policy is what stops it: every navigation of the frame is checked against it
 * before a request leaves, in Chromium, Firefox and WebKit alike.
 *
 * `csp.test.ts` holds every word here. What three browser engines do with the words is shown by
 * `scripts/seal-probe.ts`, which whoever changes this file, inline.ts, runtime.ts, the frame's routes or
 * ArtifactFrame.tsx runs, pasting its table in the pull request.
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
 * A frame's own folder, and its address in it. The frame is served as its folder's `index.html`, so an address the
 * page builds for itself (`"media/" + name + ".webp"`) resolves, by the browser's own rules, to a path under the
 * frame's token, where the version's pictures, video and audio are served by name (folder.ts).
 */
export const frameFolder = (o: FrameOrigins, base: FrameBase, token: string) => `${baseOrigin(o, base)}${framePath(base)}${token}/`;
export const frameSrc = (o: FrameOrigins, base: FrameBase, token: string) => `${frameFolder(o, base, token)}index.html`;

const unique = (xs: string[]) => [...new Set(xs)];

/** Every feature a page can ask the browser for, denied (`Permissions-Policy`), but full screen. */
export const DENIED_FEATURES = [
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
 * The frame's content security policy. `folder` is the frame's own (`frameFolder`), where it is served from one:
 * the one path besides the media path that a picture, a film or sound may come from, and nothing else may (no
 * script, no stylesheet, no font, no `fetch`).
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

/**
 * Every header the frame's response carries. `nonce` is this answer's own, for a frame with scripts on (null
 * with them off, where no script is served at all).
 */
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
 * The `allow` attribute the page gives the iframe: full screen, which the header then grants the frame
 * alone. `*`, not the default (the frame's src), because a sandboxed frame's origin is opaque and Firefox
 * matches it to no src; the frame may hold no frames of its own (`frame-src 'none'`), so it reaches no one else.
 */
export const allowAttribute = "fullscreen *";

/**
 * The page's own policy, as a `<meta http-equiv>` it puts in its head before it draws a frame: frames
 * only from the frame paths. Frame URLs carry a single-use token, so a frame navigating to one of them
 * is answered 404 and torn down; it never reaches anything else, here or anywhere.
 */
export function frameGuardPolicy(o: FrameOrigins): string {
  return `frame-src ${unique([`${o.app}${framePath("app")}`, `${o.rooms}${framePath("rooms")}`]).join(" ")}`;
}
