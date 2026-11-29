/**
 * Arctic tile motion — the SERVICE-WORKER proof rig.
 *
 * The beats shipped dead because meet.google.com is a service-worker-controlled
 * page: the assets were served on the meeting page's own origin through
 * `context.route`, Meet's worker answered those requests first (SW-initiated
 * fetches bypass Playwright's interception entirely), the <video> got a 404
 * body, and the engine failed closed behind a perfect idle tile.
 *
 * This rig runs the PRODUCT'S OWN install path — installVirtualCamera from
 * src/worker/camera.ts, and registerBeatAssetRoutes from src/beatAssets.ts on a
 * real Fastify — inside a real Chromium, on a page controlled by a Meet-shaped
 * service worker, and proves five things:
 *
 *   SW-PAGE     every beat asset loads 200 with the right bytes, under two
 *               different service-worker shapes (one that handles every
 *               request itself, one that ignores cross-origin) — plus a
 *               CONTROL that reproduces the original failure on the same page,
 *               so a pass here can't be vacuous.
 *   COMPOSITES  the canvas pixels mid-clip match the DECODED SOURCE FRAME and
 *               not the idle/end card, for every beat, and each beat rests on
 *               its ruled card.
 *   UNTAINTED   after video has been drawn, captureStream() / toDataURL() /
 *               getImageData() all still work, and the camera track handed to
 *               the "meeting" is still live. A tainted canvas would kill the
 *               bot's video in a real call.
 *   TEAMS-CSP   the current Teams media/img policy blocks both loopback and
 *               inline beats without the launch policy's CSP bypass; with the
 *               bypass, inline beats play without making the loopback request
 *               that Chrome's Local Network Access policy rejects live.
 *   CACHE       with no context.route registered, an `immutable` asset is
 *               fetched ONCE across 3 navigations (it was 3× with a route).
 *   PRESENT     a clip that was NEVER IN THE IMAGE — minted seconds earlier,
 *               held for one bot in the runtime lane (src/presentationAssets.ts)
 *               and pushed through the product's own helpers — loads over that
 *               lane in front of the same worker shape, composites onto the
 *               canvas, leaves the canvas UNTAINTED, and hands back to the
 *               canonical Arctic card. The shipped join beat runs first in the
 *               same page, so a runtime clip is proven to be an addition to the
 *               library rather than a replacement for it.
 *
 *   npm run rig:beats                 # all variants
 *   npm run rig:beats -- /tmp/out CACHE   # one variant, by name
 *
 * Needs ffmpeg (frame extraction for the pixel comparison) and, for the
 * production-shape HTTPS variant, a real certificate — see the TLS block.
 */
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import Fastify from "fastify";
import { registerBeatAssetRoutes } from "../src/beatAssets.js";
import {
  PRESENT_END_CARD,
  PresentationStore,
  registerPresentationAssetRoutes,
} from "../src/presentationAssets.js";
import {
  installVirtualCamera,
  pushCameraPresent,
  pushCameraPresentation,
} from "../src/worker/camera.js";

const BOT = dirname(dirname(fileURLToPath(import.meta.url))); // bot-service/
const TILE = join(BOT, "assets/tile");
const BEATS = join(TILE, "beats");
const outDir = process.argv[2] || join(tmpdir(), "beat-assets-sw");

const require = createRequire(join(BOT, "package.json"));
const { chromium } = require("playwright") as typeof import("playwright");

/**
 * The bot a presentation is held for in this rig. The store is bot-scoped, so
 * something has to play the part of the meeting's handle.
 */
const PRESENT_BOT = "bot_rig";

/**
 * A clip that was never in the image — which is the whole point of the
 * PRESENT variant.
 *
 * Deliberately TIME-VARYING (a mark that travels) rather than a flat colour:
 * the pixel proof below compares the canvas against the decoded SOURCE FRAME at
 * the clip's own currentTime, and a static clip would let a canvas that had
 * frozen — or that was showing a card — match anyway. It stands in for what the
 * app composes; bot-service neither knows nor cares what is in one.
 *
 * VP9-in-WebM because nothing else is playable here: the bot's Chromium has no
 * proprietary codecs (assets/README.md).
 */
let uploadedClipCache: { bytes: Buffer; path: string } | null = null;
function uploadedClip(): Buffer {
  return uploadedClipFile().bytes;
}
function uploadedClipFile(): { bytes: Buffer; path: string } {
  if (uploadedClipCache) return uploadedClipCache;
  const path = join(outDir, "uploaded.webm");
  mkdirSync(outDir, { recursive: true });
  execFileSync(
    "ffmpeg",
    // prettier-ignore
    ["-nostdin", "-v", "error", "-y",
     "-f", "lavfi", "-i", "color=c=0x15130E:s=1280x720:r=24:d=5",
     "-f", "lavfi", "-i", "color=c=0x2B5CE6:s=320x320:d=5",
     "-filter_complex", "[0][1]overlay=x='120+t*180':y=200:format=auto,format=yuv420p[v]",
     "-map", "[v]", "-an", "-t", "5",
     "-c:v", "libvpx-vp9", "-pix_fmt", "yuv420p", "-b:v", "0", "-crf", "34",
     "-row-mt", "1", "-deadline", "good", "-cpu-used", "4", path]
  );
  uploadedClipCache = { bytes: readFileSync(path), path };
  return uploadedClipCache;
}

const SAMPLE_MS = 250;
/** phase gate (≤2.62s) + clip (~5s) + hold (2s) + return gate (≤2.62s) + reverse clip (~5s) */
const PHASE_MS = 21_000;

const log: string[] = [];
const say = (s: string): void => {
  console.log(s);
  log.push(s);
};

/**
 * The stand-in for a Meet tab: a page under a service worker, with a <video>
 * that consumes the camera stream exactly as Meet's does, and a <canvas> to
 * grab frames out of it.
 */
const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>sw meet</title></head>
<body style="margin:0;background:#111">
<video id="out" autoplay muted playsinline width="640" height="360"></video>
<canvas id="grab" width="640" height="360"></canvas>
<script>
  navigator.serviceWorker.register('/sw.js').then(function (r) { console.log('sw registered'); });
</script>
</body></html>`;

/**
 * Shape A — the harsh one, and the shape the bug was reproduced with: the
 * worker claims EVERY request its clients make (same-origin and cross-origin)
 * and answers it from the network itself.
 */
const SW_ALL = `
self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  // Meet-like: handles every request itself, and invents a 404 when the
  // network has nothing (which is exactly what killed the same-origin design).
  e.respondWith(fetch(e.request).catch(() => new Response('sw-fallback', { status: 404 })));
});`;

/**
 * Shape B — the common one: the worker only cares about its own origin and
 * lets everything else go to the network untouched.
 */
const SW_SAME_ORIGIN = `
self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (new URL(e.request.url).origin !== self.location.origin) return; // not mine
  e.respondWith(fetch(e.request).catch(() => new Response('sw-fallback', { status: 404 })));
});`;

/**
 * The relevant directives observed on teams.live.com/gather.
 * Keep this intentionally smaller than Microsoft's full, changing header. In
 * particular, neither directive admits loopback HTTP, data:, or blob:; the
 * production Teams context must retain its CSP bypass as well as using an
 * inline transport that avoids Chrome's separate Local Network Access gate.
 */
const TEAMS_MEDIA_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src https://tflteams.public.onecdn.static.microsoft 'self' teams.live.com",
  "media-src https://tflteams.public.onecdn.static.microsoft",
].join(";");

const RIG_INIT = `(() => {
  window.__rigVideos = [];
  window.__rigCanvases = [];
  const orig = document.createElement.bind(document);
  document.createElement = function (tag) {
    const el = orig.apply(null, arguments);
    try {
      const t = String(tag).toLowerCase();
      if (t === 'video') window.__rigVideos.push(el);
      if (t === 'canvas') window.__rigCanvases.push(el);
    } catch (e) {}
    return el;
  };
  window.__rigSample = (withPixels) => {
    const v = document.getElementById('out');
    const g = document.getElementById('grab');
    const c = g.getContext('2d');
    let stream = null, tile = null;
    if (withPixels) {
      try { if (v.readyState >= 2) c.drawImage(v, 0, 0, 640, 360); stream = g.toDataURL('image/jpeg', 0.92); } catch (e) { stream = 'ERR:' + e; }
      try { const t0 = window.__rigCanvases[0]; if (t0) tile = t0.toDataURL('image/jpeg', 0.92); } catch (e) { tile = 'ERR:' + e; }
    }
    return {
      t: Date.now(),
      outRs: v.readyState, outW: v.videoWidth, outH: v.videoHeight,
      clips: window.__rigVideos.map((x) => ({
        src: String(x.src || '').split('/').pop(),
        origin: String(x.src || '').split('/').slice(0, 3).join('/'),
        cors: x.crossOrigin,
        paused: !!x.paused,
        ct: Math.round((x.currentTime || 0) * 1000) / 1000,
        rs: x.readyState,
        err: x.error ? (x.error.code + ':' + (x.error.message || '')) : null,
      })),
      stream, tile,
    };
  };
  /**
   * The one that protects the meeting: a canvas that has drawn a
   * non-CORS-clean video is TAINTED, and every one of these throws
   * SecurityError from then on — i.e. the bot's video dies mid-call.
   */
  /**
   * The negative control for the check above: the SAME draw, from the SAME
   * server, on an element with NO crossOrigin — a no-cors media load. If this
   * does not taint, the untainted result above proves nothing.
   */
  window.__rigTaintControl = async (url) => {
    const v = document.createElement('video');
    v.muted = true; v.preload = 'auto'; v.src = url;   // deliberately no crossOrigin
    await new Promise((r) => { v.oncanplay = r; v.onerror = r; setTimeout(r, 8000); });
    if (v.readyState < 2) return 'INCONCLUSIVE: the control video never decoded (rs=' + v.readyState + ')';
    const c = document.createElement('canvas'); c.width = 64; c.height = 36;
    try { c.getContext('2d').drawImage(v, 0, 0, 64, 36); } catch (e) { return 'drawImage THREW ' + e.name; }
    try { c.toDataURL('image/png'); return 'NOT TAINTED - toDataURL still works'; }
    catch (e) { return 'TAINTED (' + e.name + ')'; }
  };
  window.__rigTaint = () => {
    const out = {};
    const tile = window.__rigCanvases[0];
    if (!tile) return { error: 'no tile canvas' };
    try { const s = tile.captureStream(15); out.captureStream = 'ok(' + s.getVideoTracks().length + ' track)'; }
    catch (e) { out.captureStream = 'THREW ' + e.name + ': ' + e.message; }
    try { out.toDataURL = 'ok(' + tile.toDataURL('image/png').length + ' chars)'; }
    catch (e) { out.toDataURL = 'THREW ' + e.name + ': ' + e.message; }
    try { const d = tile.getContext('2d').getImageData(0, 0, 16, 16); out.getImageData = 'ok(' + d.data.length + ' bytes)'; }
    catch (e) { out.getImageData = 'THREW ' + e.name + ': ' + e.message; }
    const tr = window.__rigTrack;
    out.track = tr ? (tr.readyState + (tr.muted ? ' MUTED' : ' unmuted')) : 'none';
    const v = document.getElementById('out');
    out.consumer = 'readyState=' + v.readyState + ' ' + v.videoWidth + 'x' + v.videoHeight + (v.paused ? ' PAUSED' : ' playing');
    return out;
  };
})();`;

interface Servers {
  assetOrigin: string;
  pageOrigin: string;
  close: () => Promise<void>;
  assetHits: string[];
  /** The runtime lane a PRESENTATION is served from (src/presentationAssets.ts). */
  presentations: PresentationStore;
}

/**
 * The production shape, as closely as this box can reproduce it: the meeting
 * page on a real HTTPS origin with a real certificate, at a PUBLIC-classified
 * address (tailnet 100.64/10 — not RFC1918, so Chromium's Private Network
 * Access calls it public), fetching the assets from LOOPBACK http. That
 * exercises the two things a 127.0.0.1 → 127.0.0.1 rig cannot: mixed content
 * (an http subresource on an https page) and the PNA public→local preflight.
 */
/**
 * Filled in from the environment, because a real certificate is the only way
 * to get a SERVICE WORKER onto a non-loopback https origin, and certificates
 * are per-box. On the devbox box:
 *
 *   sudo tailscale cert --cert-file /tmp/dev.crt --key-file /tmp/dev.key <name>
 *   RIG_TLS_HOST=<name> RIG_TLS_CERT=/tmp/dev.crt RIG_TLS_KEY=/tmp/dev.key \
 *     npm run rig:beats
 *
 * Unset, that variant is SKIPPED (and says so) rather than failing: the other
 * two still prove the service-worker path, just from a loopback page.
 */
const TLS = {
  host: process.env.RIG_TLS_HOST || "",
  cert: process.env.RIG_TLS_CERT || "",
  key: process.env.RIG_TLS_KEY || "",
};
const tlsReady = Boolean(TLS.host && TLS.cert && TLS.key);

/** The product's own asset lane, on its own origin, plus a Meet-shaped page. */
async function startServers(
  sw: string,
  https = false,
  contentSecurityPolicy = "",
): Promise<Servers> {
  const assetHits: string[] = [];
  const app = Fastify();
  app.addHook("onRequest", async (req) => {
    assetHits.push(`${req.method} ${req.url} origin=${req.headers.origin ?? "-"}`);
  });
  registerBeatAssetRoutes(app, { beatsDir: BEATS, cardsDir: TILE });
  // The runtime lane, on the SAME origin as the shipped one — which is the
  // point: a presentation's clip has to clear every hurdle the shipped clips
  // clear (a Meet-shaped service worker in front of it, CORS, and the canvas
  // taint rule) despite never having been in the image.
  const presentations = new PresentationStore();
  registerPresentationAssetRoutes(app, presentations);
  await app.listen({ port: 0, host: "127.0.0.1" });
  const assetPort = (app.server.address() as { port: number }).port;

  const handler = (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse): void => {
    const url = (req.url || "/").split("?")[0];
    if (url === "/sw.js") {
      res.writeHead(200, { "content-type": "application/javascript", "cache-control": "no-store" });
      res.end(sw);
      return;
    }
    if (url === "/" || url === "/index.html") {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        ...(contentSecurityPolicy
          ? { "content-security-policy": contentSecurityPolicy }
          : {}),
      });
      res.end(PAGE_HTML);
      return;
    }
    // Everything else is Google's 404 — including /__cfx-beat/*, which is the
    // whole point of the control below.
    res.writeHead(404, { "content-type": "text/html" });
    res.end("<h1>404</h1>");
  };
  const page = https
    ? createTlsServer({ cert: readFileSync(TLS.cert), key: readFileSync(TLS.key) }, handler)
    : createServer(handler);
  await new Promise<void>((r) => page.listen(0, https ? "0.0.0.0" : "127.0.0.1", () => r()));
  const pagePort = (page.address() as { port: number }).port;

  return {
    assetOrigin: `http://127.0.0.1:${assetPort}`,
    pageOrigin: https ? `https://${TLS.host}:${pagePort}` : `http://127.0.0.1:${pagePort}`,
    assetHits,
    presentations,
    close: async () => {
      await app.close();
      await new Promise<void>((r) => page.close(() => r()));
    },
  };
}

const NORM = ["-vf", "scale=640:360,crop=640:280:0:0", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"];
const rawOf = (p: string): Buffer =>
  execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-i", p, ...NORM], { maxBuffer: 1 << 28 });
const frameAt = (p: string, t: number): Buffer =>
  execFileSync(
    "ffmpeg",
    ["-nostdin", "-v", "error", "-ss", String(Math.max(0, t)), "-i", p, "-frames:v", "1", ...NORM],
    { maxBuffer: 1 << 28 }
  );
const mae = (a: Buffer, b: Buffer): number => {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += Math.abs(a[i] - b[i]);
  return s / n;
};

function saveDataUrl(dir: string, name: string, dataUrl: string | null): string | null {
  if (!dataUrl || dataUrl.startsWith("ERR:")) return null;
  const file = join(dir, name);
  writeFileSync(file, Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64"));
  return file;
}

interface Sample {
  t: number;
  el: number;
  outRs: number;
  outW: number;
  outH: number;
  clips: { src: string; origin: string; cors: string | null; paused: boolean; ct: number; rs: number; err: string | null }[];
  stream: string | null;
  tile: string | null;
  streamFile?: string | null;
  tileFile?: string | null;
}

interface PhaseResult {
  name: string;
  fired: boolean | null;
  samples: Sample[];
  taint: Record<string, string>;
  /** For a `present` phase: the opaque asset name the store minted. */
  presentedAs?: string;
}

const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail: string): void => {
  results.push({ name, ok, detail });
  say(`${ok ? "  PASS" : "  FAIL"}  ${name} — ${detail}`);
};

async function runVariant(
  label: string,
  sw: string,
  phases: { name: string; kind: "join" | "sting" | "present" | null; ms: number }[],
  https = false
): Promise<PhaseResult[]> {
  say(`\n=== ${label} ===`);
  const srv = await startServers(sw, https);
  say(`  page=${srv.pageOrigin}  assets=${srv.assetOrigin}`);
  const framesDir = join(outDir, label, "frames");
  mkdirSync(framesDir, { recursive: true });

  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.grantPermissions(["camera", "microphone"], { origin: srv.pageOrigin });
  await context.addInitScript({ content: RIG_INIT });

  // ---- THE PRODUCT'S OWN INSTALL, with the asset origin it will be given ----
  // …with the targeted presentation primitive ON, which is what a deployment
  // running BOT_CAMERA_PRESENTATION=1 installs.
  await installVirtualCamera(
    context, join(BOT, "assets/fox.png"), TILE, BEATS, srv.assetOrigin, false, true
  );

  const responses: { url: string; status: number; sw: boolean }[] = [];
  const page = await context.newPage();
  page.on("console", (m) => {
    if (m.type() === "error" || m.text().includes("sw registered")) say(`  [page:${m.type()}] ${m.text()}`);
  });
  page.on("pageerror", (e) => say(`  [pageerror] ${e.message}`));
  page.on("requestfailed", (r) => say(`  [reqfail] ${r.url()} ${r.failure()?.errorText}`));
  page.on("response", (r) => {
    if (r.url().includes("__cfx-beat")) {
      responses.push({ url: r.url(), status: r.status(), sw: r.fromServiceWorker() });
    }
  });

  await page.goto(srv.pageOrigin, { waitUntil: "load" });
  await page.waitForTimeout(1500); // install + claim
  await page.reload({ waitUntil: "load" }); // …now the page is CONTROLLED, like Meet's
  const controlled = await page.evaluate(() => Boolean(navigator.serviceWorker.controller));
  check(`${label}: page is service-worker controlled`, controlled, `navigator.serviceWorker.controller=${controlled}`);

  // ---- CONTROL: the OLD design's URL, on this very page ----------------------
  // Same page, same worker, a page-origin /__cfx-beat/ URL and nothing serving
  // it — i.e. exactly what shipped. If this does not fail, the rig is blind.
  const control = await page.evaluate(async () => {
    const v = document.createElement("video");
    v.muted = true;
    v.preload = "auto";
    v.src = "/__cfx-beat/wink.webm"; // the page's own origin — the shipped bug
    return await new Promise<string>((res) => {
      v.oncanplaythrough = () => res("CANPLAY");
      v.onerror = () => res("ERROR " + (v.error ? v.error.code + ": " + v.error.message : "?"));
      setTimeout(() => res("TIMEOUT rs=" + v.readyState), 8000);
    });
  });
  check(
    `${label}: CONTROL — the shipped same-origin URL still fails here`,
    control.startsWith("ERROR") || control.startsWith("TIMEOUT"),
    `page-origin /__cfx-beat/wink.webm → ${control}`
  );

  const gum = await page.evaluate(async () => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: true });
      const v = document.getElementById("out") as HTMLVideoElement;
      v.srcObject = s;
      await v.play();
      (window as unknown as { __rigTrack: MediaStreamTrack }).__rigTrack = s.getVideoTracks()[0];
      return { ok: true, tracks: s.getVideoTracks().length, label: s.getVideoTracks()[0]?.label };
    } catch (e) {
      return { ok: false, err: String(e) };
    }
  });
  check(`${label}: the tile's stream reaches the meeting`, gum.ok === true, JSON.stringify(gum));
  await page.evaluate(() => {
    (window as unknown as { __cfxCamera: { setState(s: unknown): void } }).__cfxCamera.setState({ recording: true });
  });

  const out: PhaseResult[] = [];
  let presentedAs = "";
  for (const ph of phases) {
    const samples: Sample[] = [];
    let fired: boolean | null = null;
    const t0 = Date.now();
    if (ph.kind === "present") {
      // Exactly what the service does: hold the bytes for one bot, hand the
      // page an absolute URL on our origin plus the SHIPPED card to rest on,
      // then ask for it. The clip was made seconds ago and is in no image.
      const name = srv.presentations.put(PRESENT_BOT, uploadedClip());
      if (!name) throw new Error("the presentation store refused the rig's clip");
      presentedAs = name;
      // Through the PRODUCT'S OWN node-side helpers, not an inline evaluate:
      // they are the seam a controller actually calls, and a typo in one of
      // them is invisible everywhere else (the page would simply never be
      // asked, and a tile that does nothing looks exactly like a healthy one).
      const armed = await pushCameraPresentation(page, {
        id: name,
        clipUrl: `${srv.assetOrigin}/__cfx-present/${name}`,
        endCardUrl: `${srv.assetOrigin}/__cfx-beat/${PRESENT_END_CARD}`,
        holdMs: 0,
      });
      say(`  [${ph.name}] pushCameraPresentation(${name}) => ${armed}`);
      const answer = await pushCameraPresent(page, name);
      say(`  [${ph.name}] pushCameraPresent("${name}") => ${answer}`);
      fired = answer === "scheduled";
    } else if (ph.kind) {
      fired = await page.evaluate(
        (k) => (window as unknown as { __cfxCamera: { beat(k: string): boolean } }).__cfxCamera.beat(k),
        ph.kind
      );
      say(`  [${ph.name}] beat("${ph.kind}") => ${fired}`);
    }
    let i = 0;
    while (Date.now() - t0 < ph.ms) {
      const target = t0 + i * SAMPLE_MS;
      const wait = target - Date.now();
      if (wait > 0) await delay(wait);
      const s = (await page.evaluate(
        (wp) => (window as unknown as { __rigSample(w: boolean): Sample }).__rigSample(wp),
        true
      )) as Sample;
      s.el = s.t - t0;
      const idx = String(i).padStart(3, "0");
      s.streamFile = saveDataUrl(framesDir, `${ph.name}-${idx}.jpg`, s.stream);
      s.tileFile = saveDataUrl(framesDir, `tile-${ph.name}-${idx}.jpg`, s.tile);
      s.stream = null;
      s.tile = null;
      samples.push(s);
      i++;
    }
    const taint = (await page.evaluate(() =>
      (window as unknown as { __rigTaint(): Record<string, string> }).__rigTaint()
    )) as Record<string, string>;
    out.push({ name: ph.name, fired, samples, taint, ...(presentedAs ? { presentedAs } : {}) });
    // …the control element lives on the PAGE origin and is meant to be broken.
    const errs = samples[samples.length - 1]?.clips.filter((c) => c.err && c.origin === srv.assetOrigin) ?? [];
    if (errs.length) say(`  [${ph.name}] CLIP ERRORS: ${JSON.stringify(errs)}`);
    const rolled = new Map<string, number>();
    for (const s of samples) {
      for (const c of s.clips) {
        if (c.origin === srv.assetOrigin && !c.paused && c.ct > 0) rolled.set(c.src, Math.max(rolled.get(c.src) ?? 0, c.ct));
      }
    }
    say(`  [${ph.name}] clips that rolled: ${JSON.stringify(Object.fromEntries(rolled))}`);
  }

  const byUrl = new Map<string, { status: number; sw: boolean }>();
  for (const r of responses) byUrl.set(r.url, { status: r.status, sw: r.sw });
  say(`  [assets] ${byUrl.size} distinct beat assets requested by the page:`);
  for (const [url, r] of byUrl) say(`    ${r.status} fromServiceWorker=${r.sw}  ${url}`);
  const served = [...byUrl.entries()].filter(([u]) => u.startsWith(srv.assetOrigin));
  const controlResp = [...byUrl.entries()].filter(([u]) => u.startsWith(srv.pageOrigin));
  // 200 or 206. The service never answers 206 (it has no Range support and says
  // so: `accept-ranges: none`) — a 206 here is CHROMIUM's own status for a media
  // resource it served partly from its HTTP cache and partly from the wire,
  // which only happens because the assets are now cacheable (`no-cache` + an
  // ETag; they were `no-store` while interception kept the cache off). So it is
  // evidence the cache is working, not a partial load: which bytes actually
  // reached the canvas is proven separately, against the ffmpeg-decoded source
  // frame, by COMPOSITES below. At least one plain 200 is still required, so a
  // run where nothing was fetched at all cannot pass this vacuously.
  const okStatus = (s: number): boolean => s === 200 || s === 206;
  check(
    `${label}: every beat asset loaded 200/206 from bot-service`,
    served.length >= 6 && served.every(([, r]) => okStatus(r.status)) && served.some(([, r]) => r.status === 200),
    `${served.length} assets on ${srv.assetOrigin}, statuses ${[...new Set(served.map(([, r]) => r.status))].join("/")} ` +
      `(fromServiceWorker=${[...new Set(served.map(([, r]) => r.sw))].join("/")} — a passthrough worker still hands the ` +
      `page OUR bytes, because a real server is behind the URL; a 206 is Chromium reusing its cache, which the service ` +
      `never answers itself)`
  );
  check(
    `${label}: CONTROL — the page-origin URL is answered 404, as in production`,
    controlResp.length === 1 && controlResp[0][1].status === 404,
    controlResp.map(([u, r]) => `${r.status} sw=${r.sw} ${u}`).join(", ") || "none"
  );
  const gets = srv.assetHits.filter((h) => h.startsWith("GET "));
  const corsGets = gets.filter((h) => h.includes(`origin=${srv.pageOrigin}`));
  check(
    `${label}: the page asked WITH CORS (an Origin header on every asset GET)`,
    gets.length > 0 && corsGets.length === gets.length,
    `${corsGets.length}/${gets.length} GETs carried Origin: ${srv.pageOrigin} — i.e. crossOrigin="anonymous" took effect`
  );
  const corsPreflights = srv.assetHits.filter((h) => h.startsWith("OPTIONS"));
  say(`  [service] ${srv.assetHits.length} requests reached bot-service (${corsPreflights.length} preflight)`);
  for (const h of srv.assetHits.slice(0, 12)) say(`    ${h}`);

  const lastTaint = out[out.length - 1].taint;
  const clean = Object.entries(lastTaint).every(([k, v]) => k === "track" || k === "consumer" || !String(v).includes("THREW"));
  check(
    `${label}: canvas UNTAINTED after drawing video`,
    clean && String(lastTaint.track).startsWith("live"),
    JSON.stringify(lastTaint)
  );
  const taintControl = (await page.evaluate(
    (u) => (window as unknown as { __rigTaintControl(u: string): Promise<string> }).__rigTaintControl(u),
    `${srv.assetOrigin}/__cfx-beat/wink.webm`
  )) as string;
  check(
    `${label}: TAINT CONTROL — the same draw WITHOUT crossOrigin does taint`,
    taintControl.startsWith("TAINTED"),
    `no-crossOrigin <video> from the same server -> ${taintControl}`
  );

  await browser.close();
  await srv.close();
  return out;
}

/**
 * Focused replay of the production failure, without a real meeting URL. The
 * first controls use the loopback HTTP transport and inline transport under
 * Teams' enforced CSP. The fixed pass combines the production CSP bypass with
 * the Teams-only inline transport through the same installer. The latter's
 * zero-request assertion is the synthetic proof against the separate Local
 * Network Access failure seen on the live public Teams page.
 */
async function teamsCspCheck(): Promise<void> {
  say("\n=== TEAMS-CSP ===");
  const srv = await startServers(SW_SAME_ORIGIN, false, TEAMS_MEDIA_CSP);
  const browser = await chromium.launch({
    headless: true,
    args: [
      "--no-sandbox",
      "--use-fake-ui-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
    ],
  });

  interface CspPass {
    beatAccepted: boolean;
    browserGets: string[];
    clipAdvanced: boolean;
    cspErrors: string[];
    inlineVideoCount: number;
    videoStates: Array<{
      currentTime: number;
      error: number | null;
      paused: boolean;
      readyState: number;
      source: string;
    }>;
  }

  const run = async (
    bypassCSP: boolean,
    teamsCompatibility: boolean,
  ): Promise<CspPass> => {
    const firstHit = srv.assetHits.length;
    const context = await browser.newContext({
      bypassCSP,
      viewport: { width: 1280, height: 800 },
    });
    try {
      await context.grantPermissions(["camera", "microphone"], {
        origin: srv.pageOrigin,
      });
      await context.addInitScript({ content: RIG_INIT });
      await installVirtualCamera(
        context,
        join(BOT, "assets/fox.png"),
        TILE,
        BEATS,
        srv.assetOrigin,
        teamsCompatibility,
      );

      const cspErrors: string[] = [];
      const page = await context.newPage();
      page.on("console", (message) => {
        const value = message.text();
        if (/content security policy|violates the following/i.test(value)) {
          cspErrors.push(value);
        }
      });
      await page.goto(srv.pageOrigin, { waitUntil: "load" });
      await page.evaluate(async () => {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true });
        const output = document.getElementById("out") as HTMLVideoElement;
        output.srcObject = stream;
        await output.play();
      });

      // CSP rejections raise each element's error asynchronously; let the
      // engine consume them before asking whether it can schedule the beat.
      await page.waitForTimeout(750);
      const beatAccepted = await page.evaluate(() =>
        (window as unknown as { __cfxCamera: { beat(kind: string): boolean } })
          .__cfxCamera.beat("join"),
      );
      // Playwright's waitForFunction injects an eval-backed poller. Teams'
      // script-src deliberately rejects unsafe-eval, so polling belongs on the
      // Node side with ordinary page.evaluate calls instead.
      let clipAdvanced = false;
      const advanceDeadline = Date.now() + 8_000;
      while (beatAccepted && !clipAdvanced && Date.now() < advanceDeadline) {
        clipAdvanced = await page.evaluate(() =>
          (
            window as unknown as {
              __rigVideos: HTMLVideoElement[];
            }
          ).__rigVideos.some((video) => video.currentTime > 0),
        );
        if (!clipAdvanced) await delay(100);
      }
      const inlineVideoCount = await page.evaluate(() =>
        (
          window as unknown as {
            __rigVideos: HTMLVideoElement[];
          }
        ).__rigVideos.filter((video) => video.src.startsWith("data:video/"))
          .length,
      );
      const videoStates = await page.evaluate(() =>
        (
          window as unknown as {
            __rigVideos: HTMLVideoElement[];
          }
        ).__rigVideos.map((video) => ({
          currentTime: video.currentTime,
          error: video.error?.code ?? null,
          paused: video.paused,
          readyState: video.readyState,
          source: video.src.startsWith("data:") ? "data:" : video.src,
        })),
      );
      return {
        beatAccepted,
        browserGets: srv.assetHits
          .slice(firstHit)
          .filter((hit) => hit.startsWith("GET /__cfx-beat/")),
        clipAdvanced,
        cspErrors,
        inlineVideoCount,
        videoStates,
      };
    } finally {
      await context.close();
    }
  };

  try {
    const enforced = await run(false, false);
    const inlineEnforced = await run(false, true);
    const inline = await run(true, true);
    check(
      "TEAMS-CSP: CONTROL — enforcement blocks the page before any asset GET",
      enforced.browserGets.length === 0 &&
        enforced.cspErrors.length > 0 &&
        enforced.beatAccepted === false,
      `${enforced.browserGets.length} GETs, ${enforced.cspErrors.length} CSP errors, beat accepted=${enforced.beatAccepted}`,
    );
    check(
      "TEAMS-CSP: CONTROL — current policy also blocks inline media without bypass",
      inlineEnforced.browserGets.length === 0 &&
        inlineEnforced.cspErrors.length > 0 &&
        inlineEnforced.beatAccepted === false,
      `${inlineEnforced.browserGets.length} GETs, ${inlineEnforced.cspErrors.length} CSP errors, beat accepted=${inlineEnforced.beatAccepted}`,
    );
    check(
      "TEAMS-CSP: bypassed inline transport needs no loopback browser request",
      inline.browserGets.length === 0 &&
        inline.inlineVideoCount >= 5 &&
        inline.cspErrors.length === 0,
      `${inline.inlineVideoCount} inline videos, ${inline.browserGets.length} GETs, ${inline.cspErrors.length} CSP errors`,
    );
    check(
      "TEAMS-CSP: bypassed inline join beat is accepted and advances a real clip",
      inline.beatAccepted && inline.clipAdvanced,
      `beat accepted=${inline.beatAccepted}, clip advanced=${inline.clipAdvanced}, videos=${JSON.stringify(inline.videoStates)}`,
    );
  } finally {
    await browser.close();
    await srv.close();
  }
}

/** Which clip a phase actually played, and how the canvas tracked it. */
function analysePhase(label: string, ph: PhaseResult, cards: Record<string, Buffer>): void {
  // Which element rolled IN THIS PHASE — playing, not merely holding a
  // currentTime left over from the last beat. The morph leg is the one that
  // starts first (a reverse leg plays later in the same phase).
  const firstRoll = new Map<string, number>();
  for (let i = 0; i < ph.samples.length; i++) {
    for (const c of ph.samples[i].clips) {
      if (!c.paused && c.ct > 0 && !firstRoll.has(c.src)) firstRoll.set(c.src, i);
    }
  }
  const clip = [...firstRoll.entries()].sort((a, b) => a[1] - b[1])[0]?.[0];
  if (!clip) {
    check(`${label}/${ph.name}: a clip actually rolled`, false, "no <video> ever advanced");
    return;
  }
  const clipPath = join(BEATS, clip);
  const arctic = cards["arctic-card.png"];
  const codefox = cards["codefox-card.png"];

  // The instant the SOURCE is least like any card — i.e. where a canvas showing
  // the card instead of the clip cannot hide.
  let best: { s: Sample; ct: number; distinct: number } | null = null;
  for (const s of ph.samples) {
    const c = s.clips.find((x) => x.src === clip && !x.paused);
    if (!c || c.ct <= 0.6 || !s.streamFile) continue;
    const src = frameAt(clipPath, c.ct);
    const distinct = Math.min(mae(src, arctic), mae(src, codefox));
    if (!best || distinct > best.distinct) best = { s, ct: c.ct, distinct };
  }
  if (!best) {
    check(`${label}/${ph.name}: a clip actually rolled`, false, `${clip} never advanced past 0.6s`);
    return;
  }
  const canvas = rawOf(best.s.streamFile as string);
  // The sampler reads currentTime and the pixels in one evaluate, but the tile
  // paints at 15 fps — so allow the true frame to be within ±0.2s and report
  // which offset matched.
  let dv = Infinity;
  let at = best.ct;
  for (let off = -0.2; off <= 0.201; off += 1 / 24) {
    const v = mae(canvas, frameAt(clipPath, best.ct + off));
    if (v < dv) {
      dv = v;
      at = best.ct + off;
    }
  }
  const dCard = Math.min(mae(canvas, arctic), mae(canvas, codefox));
  check(
    `${label}/${ph.name}: video frames composite onto the canvas (${clip})`,
    dv < dCard && dv < 4,
    `canvas vs SOURCE FRAME @${at.toFixed(2)}s = ${dv.toFixed(2)}  |  canvas vs nearest CARD = ${dCard.toFixed(2)}  ` +
      `(source is ${best.distinct.toFixed(1)} from any card at that instant)`
  );

  // …and where it comes to rest: the ruled card for that beat.
  const expected = clip.startsWith("wink") ? "arctic-card.png" : "codefox-card.png";
  let restBest = Infinity;
  let restCard = "";
  const afterRoll = ph.samples.findIndex(
    (s, i) => i > (firstRoll.get(clip) ?? 0) && (s.clips.find((x) => x.src === clip)?.paused ?? true)
  );
  for (const s of ph.samples.slice(Math.max(0, afterRoll))) {
    if (!s.streamFile) continue;
    const px = rawOf(s.streamFile);
    for (const [name, card] of Object.entries(cards)) {
      const d = mae(px, card);
      if (d < restBest) {
        restBest = d;
        restCard = name;
      }
    }
  }
  check(
    `${label}/${ph.name}: rests on its ruled card`,
    restCard === expected && restBest < 2,
    `closest resting frame: ${restCard} (MAE ${restBest.toFixed(2)}), expected ${expected}`
  );
}

/**
 * The PRESENTATION composite: a clip that arrived at RUNTIME, over the new
 * lane, in front of a Meet-shaped service worker.
 *
 * Structurally the same proof `analysePhase` makes for the shipped library, and
 * that is deliberate — the presentation primitive reuses the beat engine whole,
 * so the evidence that it works should look identical. What is new is only
 * where the bytes came from.
 */
function analysePresent(label: string, ph: PhaseResult, cards: Record<string, Buffer>): void {
  const { path: clipPath } = uploadedClipFile();
  const arctic = cards["arctic-card.png"];
  const codefox = cards["codefox-card.png"];

  // The sampler reports each <video>'s src as a basename, and the store's
  // minted name IS that basename — so this is the presentation element and
  // nothing else on the page can be mistaken for it.
  const rolled = ph.samples.flatMap((s) =>
    s.clips.filter((c) => c.src === ph.presentedAs && !c.paused && c.ct > 0)
  );
  check(
    `${label}/${ph.name}: the RUNTIME clip loaded and rolled`,
    rolled.length > 0,
    rolled.length
      ? `${rolled.length} samples with the presentation element advancing (${ph.presentedAs})`
      : "the presentation <video> never advanced — it never loaded over the new lane"
  );
  if (!rolled.length) return;

  // The instant the source is LEAST like either card, so a canvas showing a
  // card instead of the clip has nowhere to hide.
  let best: { s: Sample; ct: number; distinct: number } | null = null;
  for (const s of ph.samples) {
    const c = s.clips.find((x) => x.src === ph.presentedAs && !x.paused);
    if (!c || c.ct <= 0.6 || !s.streamFile) continue;
    const src = frameAt(clipPath, c.ct);
    const distinct = Math.min(mae(src, arctic), mae(src, codefox));
    if (!best || distinct > best.distinct) best = { s, ct: c.ct, distinct };
  }
  if (!best) {
    check(`${label}/${ph.name}: the RUNTIME clip advanced past 0.6s`, false, "it never did");
    return;
  }
  const canvas = rawOf(best.s.streamFile as string);
  let dv = Infinity;
  let at = best.ct;
  for (let off = -0.2; off <= 0.201; off += 1 / 24) {
    const v = mae(canvas, frameAt(clipPath, best.ct + off));
    if (v < dv) {
      dv = v;
      at = best.ct + off;
    }
  }
  const dCard = Math.min(mae(canvas, arctic), mae(canvas, codefox));
  check(
    `${label}/${ph.name}: the uploaded clip's own frames reach the meeting's canvas`,
    dv < dCard && dv < 4,
    `canvas vs SOURCE FRAME @${at.toFixed(2)}s = ${dv.toFixed(2)}  |  canvas vs nearest CARD = ${dCard.toFixed(2)}  ` +
      `(source is ${best.distinct.toFixed(1)} from any card at that instant)`
  );

  // …and it hands back to CANON. A presentation is pinned to the Arctic card by
  // the service (PRESENT_END_CARD) precisely so a client's frames can never be
  // the state the tile comes to rest in (packages/brand DESIGN.md).
  let restBest = Infinity;
  let restCard = "";
  const lastRoll = ph.samples.reduce(
    (acc, s, i) =>
      s.clips.some((c) => c.src === ph.presentedAs && !c.paused && c.ct > 0) ? i : acc,
    -1
  );
  for (const s of ph.samples.slice(lastRoll + 1)) {
    if (!s.streamFile) continue;
    const px = rawOf(s.streamFile);
    for (const [name, card] of Object.entries(cards)) {
      const d = mae(px, card);
      if (d < restBest) {
        restBest = d;
        restCard = name;
      }
    }
  }
  check(
    `${label}/${ph.name}: returns to the canonical Arctic card, never resting on client frames`,
    restCard === "arctic-card.png" && restBest < 2,
    `closest resting frame: ${restCard} (MAE ${restBest.toFixed(2)}), expected arctic-card.png`
  );
}

/**
 * The separately-measured penalty the route was also costing: registering ANY
 * route turns Chromium's HTTP cache off for the whole context.
 */
async function cacheCheck(): Promise<void> {
  say("\n=== CACHE ===");
  let hits = 0;
  const srv = createServer((req, res) => {
    if ((req.url || "").startsWith("/asset.js")) {
      hits++;
      res.writeHead(200, {
        "content-type": "application/javascript",
        "cache-control": "public, max-age=31536000, immutable",
      });
      res.end("window.__x=1;");
      return;
    }
    res.writeHead(200, { "content-type": "text/html", "cache-control": "no-cache" });
    res.end('<script src="/asset.js"></script>ok');
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const origin = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;

  const run = async (withRoute: boolean): Promise<number> => {
    hits = 0;
    const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
    const context = await browser.newContext();
    if (withRoute) {
      // What the shipped code did.
      await context.route("**/__cfx-beat/**", (route) => route.fulfill({ status: 404, body: "" }));
    } else {
      // What the fix does: the product's install, with no interception at all.
      await installVirtualCamera(context, join(BOT, "assets/fox.png"), TILE, BEATS, "http://127.0.0.1:1");
    }
    const page = await context.newPage();
    for (let i = 0; i < 3; i++) await page.goto(origin, { waitUntil: "load" });
    await browser.close();
    return hits;
  };

  const fixed = await run(false);
  const routed = await run(true);
  srv.close();
  check(
    "CACHE: an immutable asset is fetched once across 3 navigations",
    fixed === 1 && routed > fixed,
    `no route (the fix): ${fixed} fetch(es)  |  with a context.route (the bug): ${routed} fetches`
  );
}

const only = process.argv[3] || "";
const wanted = (label: string): boolean => !only || label.includes(only);

async function main(): Promise<void> {
  if (!only) rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const cards = {
    "arctic-card.png": rawOf(join(TILE, "arctic-card.png")),
    "codefox-card.png": rawOf(join(TILE, "codefox-card.png")),
  };

  // Shape A: the worker answers everything. Full sweep — join + three stings,
  // so all four clips in the shipped library are exercised.
  if (wanted("SW-handles-everything")) {
  const a = await runVariant("SW-handles-everything", SW_ALL, [
    { name: "idle", kind: null, ms: 2000 },
    { name: "join", kind: "join", ms: PHASE_MS },
    { name: "sting-1", kind: "sting", ms: PHASE_MS },
    { name: "sting-2", kind: "sting", ms: PHASE_MS },
    { name: "sting-3", kind: "sting", ms: PHASE_MS },
  ]);
  check(
    "SW-handles-everything: beat(\"join\") was accepted",
    a.find((p) => p.name === "join")?.fired === true,
    `join fired=${a.find((p) => p.name === "join")?.fired}`
  );
  for (const ph of a) if (ph.name !== "idle") analysePhase("SW-handles-everything", ph, cards);
  }

  // Shape B: the worker ignores cross-origin (the common shape) — one beat is
  // enough to show the assets never touch its scope.
  if (wanted("SW-ignores-cross-origin")) {
  const b = await runVariant("SW-ignores-cross-origin", SW_SAME_ORIGIN, [
    { name: "join", kind: "join", ms: PHASE_MS },
  ]);
  check(
    "SW-ignores-cross-origin: beat(\"join\") was accepted",
    b[0].fired === true,
    `join fired=${b[0].fired}`
  );
  analysePhase("SW-ignores-cross-origin", b[0], cards);
  }

  if (wanted("TEAMS-CSP")) await teamsCspCheck();

  // Shape C: production's own shape — an HTTPS page on a PUBLIC address, under
  // a worker that claims everything, reaching loopback http. Mixed content and
  // the Private Network Access preflight both live here, and nowhere else.
  if (wanted("HTTPS-public-page") && !tlsReady) {
    say("\n=== HTTPS-public-page: SKIPPED (set RIG_TLS_HOST/CERT/KEY — see the TLS block) ===");
  } else if (wanted("HTTPS-public-page")) {
  const c = await runVariant(
    "HTTPS-public-page",
    SW_ALL,
    [{ name: "join", kind: "join", ms: PHASE_MS }],
    true
  );
  check(
    "HTTPS-public-page: beat(\"join\") was accepted",
    c[0].fired === true,
    `join fired=${c[0].fired}`
  );
  analysePhase("HTTPS-public-page", c[0], cards);
  }

  // Shape D: the PRESENTATION primitive. A clip made seconds ago, held for one
  // bot, served over the runtime lane, in front of the worker shape that killed
  // the shipped beats. A join beat runs first so the proof is that a runtime
  // clip coexists with the shipped library rather than replacing it.
  if (wanted("PRESENT")) {
  const d = await runVariant("PRESENT", SW_ALL, [
    { name: "join", kind: "join", ms: PHASE_MS },
    { name: "present", kind: "present", ms: PHASE_MS },
  ]);
  const present = d.find((p) => p.name === "present");
  check(
    'PRESENT: present() was accepted ("scheduled")',
    present?.fired === true,
    `present fired=${present?.fired}`
  );
  // The shipped library still works on the same tile — a runtime clip is an
  // addition, not a replacement.
  analysePhase("PRESENT", d[0], cards);
  if (present) analysePresent("PRESENT", present, cards);
  }

  if (wanted("CACHE")) await cacheCheck();

  say("\n================ VERDICT ================");
  for (const r of results) say(`${r.ok ? "PASS" : "FAIL"}  ${r.name}`);
  const failed = results.filter((r) => !r.ok);
  say(`\n${results.length - failed.length}/${results.length} checks passed`);
  writeFileSync(join(outDir, "rig-log.txt"), log.join("\n"));
  say(`frames + log in ${outDir} (${readdirSync(outDir).join(", ")})`);
  if (failed.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
