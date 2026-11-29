/**
 * The suite's PDF renderer: headless Chromium behind one
 * endpoint, on a network only the process running render jobs shares, with nothing installed from npm.
 *
 *   POST /render  { html, page, timeoutMs, maxPages }  ->  200 application/pdf, or a refusal
 *   GET  /health                                       ->  { ok, build, chromium }, ok once a one-line
 *                                                          page has rendered (a self-test at start, so a
 *                                                          box that refuses Chromium's sandbox says so)
 *
 * `page`: { size: "A4" | "Letter", landscape, margin: { top, right, bottom, left } in mm, header, footer
 * (Chromium's templates), cssPageSize (the page's own @page decides) }. A 200 carries the page count, how
 * many requests the page tried and was refused, and what made it (`X-Render-*`, `X-Renderer-*`). A
 * refusal is JSON `{ error, message, pages? }`: 422 for the page's own fault (`deadline`,
 * `out-of-memory`, `crashed`, `too-many-pages`), 413 for a body over RENDERER_MAX_BODY_MB, 400 for one
 * that is not a render. One render runs at a time; the next waits for it.
 *
 * Settings (environment): RENDERER_PORT (3482), RENDERER_MAX_BODY_MB (50), RENDERER_CHROMIUM (the
 * image's pinned chrome-headless-shell), RENDERER_TMP (/tmp), RENDERER_NO_SANDBOX (a development host
 * without user namespaces only: the image never sets it), and RENDERER_IMAGE and GIT_SHA, reported with
 * each PDF as its provenance.
 */
import { execFile } from "node:child_process";
import http from "node:http";
import { tmpdir } from "node:os";
import { Refusal, render } from "./render.mjs";

const env = process.env;
const PORT = Number(env.RENDERER_PORT || 3482);
const MAX_BODY = Number(env.RENDERER_MAX_BODY_MB || 50) * 1024 * 1024;
const CHROMIUM = env.RENDERER_CHROMIUM || "/opt/chromium/chrome-headless-shell";
const cfg = { chromium: CHROMIUM, tmp: env.RENDERER_TMP || tmpdir(), noSandbox: env.RENDERER_NO_SANDBOX === "1", log };
const BUILD = env.GIT_SHA || "dev";
const IMAGE = env.RENDERER_IMAGE || "";

function log(line) {
  console.log(`${new Date().toISOString()} renderer: ${line}`);
}

const chromium = await new Promise((resolve) =>
  execFile(CHROMIUM, ["--version"], { timeout: 15_000 }, (err, out) => resolve(err ? null : out.trim())),
);
if (!chromium) {
  log(`no browser at ${CHROMIUM}: refusing to start`);
  process.exit(1);
}
if (cfg.noSandbox) log("WARNING: RENDERER_NO_SANDBOX=1, Chromium's own sandbox is off. A development host only; the image never sets it.");

const SIZES = new Set(["A4", "Letter"]);
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const isMm = (v) => v === undefined || (typeof v === "number" && v >= 0 && v <= 100);
const isTemplate = (v) => v === undefined || (typeof v === "string" && v.length <= 256 * 1024);

/** The request as a render, or why it is not one. */
function parseJob(body) {
  let job;
  try {
    job = JSON.parse(body);
  } catch {
    return "the body is not JSON";
  }
  if (!job || typeof job.html !== "string" || !job.html) return "html is required";
  if (!isInt(job.timeoutMs, 1_000, 900_000)) return "timeoutMs is a whole number of milliseconds, 1000 to 900000";
  if (!isInt(job.maxPages, 1, 100_000)) return "maxPages is a whole number, 1 to 100000";
  const page = job.page ?? {};
  if (typeof page !== "object") return "page is an object";
  if (page.size !== undefined && !SIZES.has(page.size)) return "page.size is A4 or Letter";
  const m = page.margin ?? {};
  if (![m.top, m.right, m.bottom, m.left].every(isMm)) return "page.margin's sides are millimetres, 0 to 100";
  if (!isTemplate(page.header) || !isTemplate(page.footer)) return "page.header and page.footer are HTML of at most 256 KB";
  return { html: job.html, page, timeoutMs: job.timeoutMs, maxPages: job.maxPages };
}

const provenance = { "X-Renderer-Build": BUILD, "X-Renderer-Chromium": chromium, ...(IMAGE ? { "X-Renderer-Image": IMAGE } : {}) };

function answer(res, status, body, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...provenance, ...headers });
  res.end(JSON.stringify(body));
}

let draining = false;
let health = { ok: false, error: "starting", message: "The self-test has not run yet." };
const SELF_TEST = { html: "<!doctype html><html><body><p>Library's renderer, testing itself.</p></body></html>", page: {}, timeoutMs: 30_000, maxPages: 1 };
let queue = render(SELF_TEST, cfg).then(
  () => {
    health = { ok: true };
    log("self-test rendered");
  },
  (err) => {
    health = { ok: false, error: err.code ?? "failed", message: err.message };
    log(`self-test FAILED (${health.error}): ${err.message}`);
  },
);

const server = http.createServer((req, res) => {
  const path = new URL(req.url ?? "/", "http://renderer").pathname;
  if (req.method === "GET" && path === "/health") {
    const ok = health.ok && !draining;
    return answer(res, ok ? 200 : 503, { ...(draining ? { ok: false, error: "draining" } : health), build: BUILD, chromium, image: IMAGE || null });
  }
  if (path !== "/render") return answer(res, 404, { error: "not-found", message: "POST /render or GET /health" });
  if (req.method !== "POST") return answer(res, 405, { error: "method", message: "POST /render" }, { Allow: "POST" });
  if (draining) return answer(res, 503, { error: "draining", message: "The renderer is stopping." });
  if (Number(req.headers["content-length"] ?? 0) > MAX_BODY) {
    answer(res, 413, { error: "too-large", message: `The page is over the ${MAX_BODY / 1024 / 1024} MB the renderer takes.` }, { Connection: "close" });
    return void req.destroy();
  }
  const chunks = [];
  let size = 0;
  let over = false;
  req.on("data", (c) => {
    size += c.length;
    if (size > MAX_BODY && !over) {
      over = true;
      answer(res, 413, { error: "too-large", message: `The page is over the ${MAX_BODY / 1024 / 1024} MB the renderer takes.` }, { Connection: "close" });
      req.destroy();
    } else if (!over) chunks.push(c);
  });
  req.on("end", () => {
    if (over) return;
    const job = parseJob(Buffer.concat(chunks).toString("utf8"));
    if (typeof job === "string") return answer(res, 400, { error: "bad-request", message: job });
    const run = queue.then(async () => {
      try {
        const out = await render(job, cfg);
        health = { ok: true };
        log(`rendered ${out.pages} page(s) in ${out.ms} ms, ${out.blocked.length} request(s) refused`);
        res.writeHead(200, {
          "Content-Type": "application/pdf",
          "Content-Length": out.pdf.length,
          "Cache-Control": "no-store",
          "X-Render-Pages": String(out.pages),
          "X-Render-Blocked": String(out.blocked.length),
          "X-Render-Ms": String(out.ms),
          ...provenance,
        });
        res.end(out.pdf);
      } catch (err) {
        if (err instanceof Refusal) {
          log(`refused: ${err.code}: ${err.message}`);
          return answer(res, 422, { error: err.code, message: err.message, ...(err.pages ? { pages: err.pages } : {}) }, { "X-Render-Blocked": String(err.blocked?.length ?? 0) });
        }
        log(`failed: ${err instanceof Error ? err.stack : String(err)}`);
        answer(res, 500, { error: "failed", message: "The renderer failed; its log says why." });
      }
    });
    queue = run.catch(() => {});
  });
});

server.requestTimeout = 0;
server.listen(PORT, "0.0.0.0", () => log(`listening on ${PORT}, ${chromium}, build ${BUILD}`));

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    draining = true;
    log(`${signal}: finishing the render in hand`);
    server.close();
    queue.then(() => process.exit(0));
  });
}
