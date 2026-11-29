/**
 * One render: a fresh Chromium for every page, so nothing one organisation's document did is still in
 * the browser when the next one arrives. It is started on a pipe (no debugging port), with a dead proxy
 * and a resolver that answers nothing, given the HTML with every request that is not `data:` aborted,
 * printed, and killed with its whole process group, its profile directory removed. Library sends what
 * the page may cost (`timeoutMs`, `maxPages`); this enforces it.
 *
 * What a failure says (`Refusal.code`): `deadline` (it ran past `timeoutMs`: an endless script, or a
 * document too big to print in time), `out-of-memory` (the container's memory limit killed a Chromium
 * process, or V8 ran out of heap), `crashed` (any other death), `too-many-pages` (counted after
 * printing). Each is the page's fault, never retried by Library.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Cdp } from "./cdp.mjs";

export class Refusal extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

/** What V8 and Chromium print when a page runs out of memory. */
const OOM_WORDS = /out of memory|Reached heap limit|Allocation failed|OOM/i;

/** How many processes the container's memory limit has killed so far (cgroup v2), or null outside one. */
async function oomKills() {
  try {
    return Number(/^oom_kill (\d+)$/m.exec(await readFile("/sys/fs/cgroup/memory.events", "utf8"))?.[1] ?? 0);
  } catch {
    return null;
  }
}

/** Half the container's memory limit, for V8's heap, so a script that hoards memory dies in V8 before the box notices. */
export async function heapLimitMb() {
  try {
    const max = (await readFile("/sys/fs/cgroup/memory.max", "utf8")).trim();
    return max === "max" ? null : Math.max(64, Math.floor(Number(max) / 1024 / 1024 / 2));
  } catch {
    return null;
  }
}

/** The pages in a PDF Chromium printed: each page object is `/Type /Page` (Skia writes no object streams). */
export function countPages(pdf) {
  return pdf.toString("latin1").match(/\/Type\s*\/Page(?![A-Za-z])/g)?.length ?? 0;
}

/** Fonts, images and the next two frames: what a page needs before it is printed. */
const SETTLE = `(async () => {
  await document.fonts.ready;
  await Promise.all([...document.images].map((i) => i.complete ? null : new Promise((r) => { i.addEventListener("load", r, { once: true }); i.addEventListener("error", r, { once: true }); })));
  await new Promise((r) => { const t = setTimeout(r, 200); requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); r(); })); });
  return true;
})()`;

const MM_PER_INCH = 25.4;
const SIZES = { A4: [210, 297], Letter: [215.9, 279.4] };

/** The page options Library sends, as Chromium's printToPDF takes them. */
export function printOptions(page = {}) {
  const [w, h] = SIZES[page.size ?? "A4"];
  const m = page.margin ?? {};
  return {
    landscape: !!page.landscape,
    printBackground: true,
    preferCSSPageSize: !!page.cssPageSize,
    paperWidth: w / MM_PER_INCH,
    paperHeight: h / MM_PER_INCH,
    marginTop: (m.top ?? 0) / MM_PER_INCH,
    marginRight: (m.right ?? 0) / MM_PER_INCH,
    marginBottom: (m.bottom ?? 0) / MM_PER_INCH,
    marginLeft: (m.left ?? 0) / MM_PER_INCH,
    displayHeaderFooter: !!(page.header || page.footer),
    headerTemplate: page.header ?? "<span></span>",
    footerTemplate: page.footer ?? "<span></span>",
    generateTaggedPDF: true,
    transferMode: "ReturnAsStream",
  };
}

function chromiumArgs(dir, cfg, heapMb) {
  return [
    // The image's chrome-headless-shell is headless whatever it is told; a full Chromium (a development
    // host's) needs telling.
    "--headless",
    "--remote-debugging-pipe",
    `--user-data-dir=${dir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    // /dev/shm is a container's 64 MB; /tmp is the tmpfs sized for this.
    "--disable-dev-shm-usage",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-default-apps",
    "--disable-domain-reliability",
    "--disable-sync",
    "--disable-breakpad",
    "--no-pings",
    "--mute-audio",
    "--hide-scrollbars",
    "--font-render-hinting=none",
    // The network stack's own refusal, under the container's (no route out) and above the interception
    // (every request but data: aborted): everything goes to a proxy nothing listens on, loopback
    // included, and no name resolves.
    "--proxy-server=socks5://127.0.0.1:9",
    "--proxy-bypass-list=<-loopback>",
    "--host-resolver-rules=MAP * ~NOTFOUND",
    ...(heapMb ? [`--js-flags=--max-old-space-size=${heapMb}`] : []),
    ...(cfg.noSandbox ? ["--no-sandbox"] : []),
    "about:blank",
  ];
}

/**
 * Renders `job` ({ html, page, timeoutMs, maxPages }) to a PDF: { pdf, pages, blocked, ms }, or throws a
 * Refusal. `cfg`: { chromium, tmp, noSandbox, log }.
 */
export async function render(job, cfg) {
  const started = Date.now();
  const dir = await mkdtemp(join(cfg.tmp, "render-"));
  const blocked = [];
  const before = await oomKills();
  const heapMb = await heapLimitMb();
  let stderr = "";
  const child = spawn(cfg.chromium, chromiumArgs(dir, cfg, heapMb), {
    stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
    detached: true,
    env: { HOME: dir, XDG_CONFIG_HOME: dir, XDG_CACHE_HOME: dir, TMPDIR: dir, LANG: "C.UTF-8", TZ: "UTC" },
  });
  // The memory limit's killer takes the browser before this server, whose size it would otherwise weigh.
  writeFile(`/proc/${child.pid}/oom_score_adj`, "1000").catch(() => {});
  child.stderr.on("data", (c) => (stderr = (stderr + c.toString("utf8")).slice(-16_384)));
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  child.once("error", () => {});
  const cdp = new Cdp(child.stdio[3], child.stdio[4]);

  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Refusal("deadline", `The page did not finish rendering within ${Math.round(job.timeoutMs / 1000)} s.`)), job.timeoutMs);
  });
  const crashed = new Promise((_, reject) => {
    cdp.on((method, params) => {
      // Target.targetCrashed names the termination status: `oom` when V8 or the allocator gave up.
      if (method === "Target.targetCrashed" && params.status === "oom") reject(new Refusal("out-of-memory", "The page ran out of memory and was stopped."));
      if (method === "Inspector.targetCrashed" || method === "Target.targetCrashed") reject(new Refusal("crashed", `The page crashed the browser${params.status ? ` (${params.status})` : ""}.`));
    });
    exited.then(({ code, signal }) => reject(new Refusal("crashed", `The browser exited (${signal ?? `code ${code}`}).`)));
  });
  // Whichever loses the race still settles later: nothing may be left to reject unheard.
  deadline.catch(() => {});
  crashed.catch(() => {});

  const work = async () => {
    await cdp.send("Target.setDiscoverTargets", { discover: true });
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const send = (method, params) => cdp.send(method, params, sessionId);
    cdp.on((method, params, from) => {
      if (from !== sessionId) return;
      if (method === "Fetch.requestPaused") {
        const url = String(params.request?.url ?? "");
        if (url.startsWith("data:")) return void send("Fetch.continueRequest", { requestId: params.requestId }).catch(() => {});
        blocked.push(url.slice(0, 300));
        // A navigation (a meta refresh, `location`, a form) failed as blocked would commit the browser's
        // error page over the document; aborted, it never happened and the page stays as it was.
        const errorReason = params.resourceType === "Document" ? "Aborted" : "BlockedByClient";
        send("Fetch.failRequest", { requestId: params.requestId, errorReason }).catch(() => {});
      } else if (method === "Network.requestWillBeSent") {
        const url = String(params.request?.url ?? "");
        if (!url.startsWith("data:") && !blocked.includes(url.slice(0, 300))) blocked.push(url.slice(0, 300));
      } else if (method === "Network.webSocketCreated") {
        blocked.push(String(params.url ?? "").slice(0, 300));
      }
    });
    await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    await send("Network.enable", {});
    await send("Page.enable", {});
    await send("Emulation.setEmulatedMedia", { media: "print", features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    const { frameTree } = await send("Page.getFrameTree", {});
    await send("Page.setDocumentContent", { frameId: frameTree.frame.id, html: job.html });
    await send("Runtime.evaluate", { expression: SETTLE, awaitPromise: true, returnByValue: true });
    const { stream } = await send("Page.printToPDF", printOptions(job.page));
    const parts = [];
    for (;;) {
      const r = await send("IO.read", { handle: stream, size: 1 << 20 });
      parts.push(Buffer.from(r.data, r.base64Encoded ? "base64" : "utf8"));
      if (r.eof) break;
    }
    await send("IO.close", { handle: stream }).catch(() => {});
    return Buffer.concat(parts);
  };

  try {
    const pdf = await Promise.race([work(), deadline, crashed]);
    const pages = countPages(pdf);
    if (pages > job.maxPages) throw new Refusal("too-many-pages", `The document is ${pages} pages, over the ${job.maxPages} a render may make.`, { pages });
    return { pdf, pages, blocked, ms: Date.now() - started };
  } catch (err) {
    const fatal = stderr.split("\n").find((l) => l.includes(":FATAL:") || OOM_WORDS.test(l));
    if (fatal) cfg.log(`the browser said: ${fatal.slice(0, 500)}`);
    const after = await oomKills();
    if (err instanceof Refusal && err.code === "crashed" && ((before !== null && after !== null && after > before) || OOM_WORDS.test(stderr)))
      throw new Refusal("out-of-memory", "The page ran out of memory and was stopped.", { blocked });
    if (err instanceof Refusal) throw Object.assign(err, { blocked });
    // A command the browser refused (it died mid-way, or printing failed).
    throw new Refusal("crashed", `The browser could not render the page: ${err instanceof Error ? err.message : String(err)}`, { blocked });
  } finally {
    clearTimeout(timer);
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // Already gone.
    }
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5_000))]);
    cdp.close(new Error("render finished"));
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    if (blocked.length) cfg.log(`blocked ${blocked.length} request(s): ${blocked.slice(0, 20).join(" ")}`);
  }
}
