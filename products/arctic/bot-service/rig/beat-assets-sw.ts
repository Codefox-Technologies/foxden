/**
 * The camera tile's motion clips, played through the product's own install path in a real Chromium, on a page
 * controlled by a Meet-shaped service worker. Meet's page is one, and a service worker's own requests bypass
 * Playwright's `context.route`.
 * pnpm run rig:beats                    # all variants
 * pnpm run rig:beats /tmp/out CACHE     # one variant, by name
 * Needs ffmpeg and, for the HTTPS variant, a real certificate (see TLS below).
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
import { installVirtualCamera } from "../src/worker/camera.js";

const BOT = dirname(dirname(fileURLToPath(import.meta.url))); // bot-service/
const TILE = join(BOT, "assets/tile");
const BEATS = join(TILE, "beats");
const outDir = process.argv[2] || join(tmpdir(), "beat-assets-sw");

const require = createRequire(join(BOT, "package.json"));
const { chromium } = require("playwright") as typeof import("playwright");

const SAMPLE_MS = 250;
/** phase gate (≤2.62s) + clip (~5s) + hold (2s) + return gate (≤2.62s) + reverse clip (~5s) */
const PHASE_MS = 21_000;

const log: string[] = [];
const say = (s: string): void => {
  console.log(s);
  log.push(s);
};

const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>sw meet</title></head>
<body style="margin:0;background:#111">
<video id="out" autoplay muted playsinline width="640" height="360"></video>
<canvas id="grab" width="640" height="360"></canvas>
<script>
  navigator.serviceWorker.register('/sw.js').then(function (r) { console.log('sw registered'); });
</script>
</body></html>`;

/**
 * Shape A, the harsh one: the worker claims every request, same-origin and cross-origin, and answers it from
 * the network.
 */
const SW_ALL = `
self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  // Meet-like: handles every request itself, and invents a 404 when the
  // network has nothing (which is exactly what killed the same-origin design).
  e.respondWith(fetch(e.request).catch(() => new Response('sw-fallback', { status: 404 })));
});`;

/** Shape B, the common one: the worker leaves other origins alone. */
const SW_SAME_ORIGIN = `
self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (new URL(e.request.url).origin !== self.location.origin) return; // not mine
  e.respondWith(fetch(e.request).catch(() => new Response('sw-fallback', { status: 404 })));
});`;

/**
 * The directives that matter on teams.live.com/gather. None admits loopback HTTP, data: or blob:, so the
 * production Teams context needs both its CSP bypass and inline clips.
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
}

/**
 * A real HTTPS origin at an address Chromium calls public, fetching from loopback http. Only this shape
 * exercises mixed content and the private network preflight.
 */
/**
 * A service worker on a non-loopback https origin needs a real certificate, and certificates are per box:
 * sudo tailscale cert --cert-file /tmp/dev.crt --key-file /tmp/dev.key <name>
 * RIG_TLS_HOST=<name> RIG_TLS_CERT=/tmp/dev.crt RIG_TLS_KEY=/tmp/dev.key pnpm run rig:beats
 * Unset, that variant is skipped and says so.
 */
const TLS = {
  host: process.env.RIG_TLS_HOST || "",
  cert: process.env.RIG_TLS_CERT || "",
  key: process.env.RIG_TLS_KEY || "",
};
const tlsReady = Boolean(TLS.host && TLS.cert && TLS.key);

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
    // Everything else is a 404, /__cfx-beat/* included: the control below depends on it.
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
}

const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail: string): void => {
  results.push({ name, ok, detail });
  say(`${ok ? "  PASS" : "  FAIL"}  ${name} — ${detail}`);
};

async function runVariant(
  label: string,
  sw: string,
  phases: { name: string; kind: "join" | "sting" | null; ms: number }[],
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

  await installVirtualCamera(
    context, join(BOT, "assets/fox.png"), TILE, BEATS, srv.assetOrigin, false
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
  await page.reload({ waitUntil: "load" }); // The page is now controlled, like Meet's.
  const controlled = await page.evaluate(() => Boolean(navigator.serviceWorker.controller));
  check(`${label}: page is service-worker controlled`, controlled, `navigator.serviceWorker.controller=${controlled}`);

  // The control: a page-origin URL with nothing serving it must fail, or the rig is blind.
  const control = await page.evaluate(async () => {
    const v = document.createElement("video");
    v.muted = true;
    v.preload = "auto";
    v.src = "/__cfx-beat/wink.webm";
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
  for (const ph of phases) {
    const samples: Sample[] = [];
    let fired: boolean | null = null;
    const t0 = Date.now();
    if (ph.kind) {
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
    out.push({ name: ph.name, fired, samples, taint });
    // The control element lives on the page origin and is meant to be broken.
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
  // The service never answers 206; Chromium reports one for media served partly from its cache. At least one
  // plain 200 is still required, so a run that fetched nothing cannot pass.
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
 * The controls use loopback and inline clips under Teams' CSP; the fixed pass adds the CSP bypass and must
 * make no loopback request, which Chrome's Local Network Access policy would reject.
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

      // CSP rejections raise each element's error later: let the engine see them before asking whether it can
      // schedule.
      await page.waitForTimeout(750);
      const beatAccepted = await page.evaluate(() =>
        (window as unknown as { __cfxCamera: { beat(kind: string): boolean } })
          .__cfxCamera.beat("join"),
      );
      // Playwright's waitForFunction uses eval, which Teams' script-src rejects, so poll from Node.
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

function analysePhase(label: string, ph: PhaseResult, cards: Record<string, Buffer>): void {
  // Playing in this phase, not merely holding a currentTime left from the last beat.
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

  // The instant the source is least like any card, where a canvas showing the card instead cannot hide.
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
  // The tile paints at 15 fps, so allow the true frame to be within 0.2s.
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

/** Registering any route turns Chromium's HTTP cache off for the whole context. */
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
      await context.route("**/__cfx-beat/**", (route) => route.fulfill({ status: 404, body: "" }));
    } else {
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

  // Shape B: one beat is enough to show the assets never touch its scope.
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

  // Shape C, production's own: an HTTPS page on a public address reaching loopback http.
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
