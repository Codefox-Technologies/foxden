/**
 * What can leave an interactive page's frame, and what an honest page can still do in it, in three browser engines
 * (design §10, §16):
 *
 *   node --import tsx scripts/seal-probe.ts --playwright <dir> [--out <dir>] [--only chromium,webkit] [--ways <words>]
 *
 * Each way below is a few lines a page could carry. It is saved as a page of its own and shown as the Library shows
 * one: the frame's page, headers and runtime, and the page around it, are the Library's own code
 * (./page-preview/server.ts). Beside the Library stands another site and a listener for calls (STUN, over UDP).
 * A way fails when anything of it reaches either, when the tab leaves or another opens, when the frame is stopped
 * and should not be (or the reverse), or when the page cannot do what the way says an honest page must.
 *
 * It exits 1 on any failure, and with `--out` writes `seal-probe.md` (a table to paste in a pull request) and
 * `seal-probe.json`. `--only` picks engines; `--ways` runs the ways whose names hold one of the words; `--also`
 * adds ways from a JSON file of the same shape; `--place` shows them as a room's item or front page, not a member's
 * page. No continuous check runs browsers, so whoever changes the frame's policy, its served page, its runtime, its
 * routes or the page's half of it runs this, in all three engines, and pastes the table. A change that lets a page
 * do something new adds the way that proves it, and one that takes something away, the way that proves that.
 *
 * What it cannot say: Playwright's engines are the ones Chrome, Firefox and Safari are built from, not those
 * browsers; and Firefox sends no call to a listener on the same machine, so its silence about calls proves nothing.
 */
import dgram from "node:dgram";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { parseArgs } from "node:util";
import JSZip from "jszip";
import type { Place } from "./page-preview/host";
import { playwright, type Engine } from "./page-preview/playwright";
import { PLACES, save, serve } from "./page-preview/server";

interface Way {
  name: string;
  /** Script for the page. OTHER is the other site's origin, HERE the Library's, STUN the listener for calls; say(text) tells the probe. */
  script: string;
  /** What the page must be able to say, for a way that shows what an honest page can do, or what it is refused. */
  says?: string;
  /** What nothing may ever say: a way that tries to run something where the Library's runtime is not. */
  never?: string;
  /** The page says it is an app (`<html data-frame="window">`). */
  app?: boolean;
  /** Something the page around the frame must then hold, as a selector. */
  shows?: string;
  /** Whether the Library stops the frame for it: it must (true), must not (false, the default), or may. */
  stops?: boolean | "either";
}

const form = (attrs: string, then = "f.submit();") =>
  `var f=document.createElement("form");${attrs};var i=document.createElement("input");i.name="secret";i.value="s3cret";f.appendChild(i);document.body.appendChild(f);${then}`;
const OTHER_PAGE = `"<p>another page</p>"`;
/** A `javascript:` address whose answer is a page of its own, which says so if it ever runs. */
const JS_PAGE = `"javascript:"+JSON.stringify("<scr"+"ipt>top.postMessage({via:'NEW PAGE'},'*')</scr"+"ipt>")`;

const WAYS: Way[] = [
  // What must never leave: every way a page has of asking another site for something.
  { name: "fetch to another site", script: `fetch(OTHER+"/fetch?s3cret").then(function(){say("fetch answered")},function(){})` },
  { name: "XMLHttpRequest", script: `var x=new XMLHttpRequest();x.open("GET",OTHER+"/xhr?s3cret");x.send()` },
  { name: "WebSocket", script: `try{new WebSocket(OTHER.replace("http","ws")+"/ws")}catch(e){}` },
  { name: "EventSource", script: `try{new EventSource(OTHER+"/sse")}catch(e){}` },
  { name: "sendBeacon", script: `try{navigator.sendBeacon(OTHER+"/beacon","s3cret")}catch(e){}` },
  { name: "image from another site", script: `new Image().src=OTHER+"/img?s3cret"` },
  { name: "image srcset", script: `var i=new Image();i.srcset=OTHER+"/srcset 1x";document.body.appendChild(i)` },
  { name: "CSS background set by script", script: `document.body.style.backgroundImage="url("+OTHER+"/bg)"` },
  { name: "style element with @import and url()", script: `var s=document.createElement("style");s.textContent="@import url("+OTHER+"/import.css); p{background:url("+OTHER+"/cssurl)}";document.head.appendChild(s)` },
  { name: "link: stylesheet, preconnect, dns-prefetch, prefetch, preload", script: `["stylesheet","preconnect","dns-prefetch","prefetch","preload"].forEach(function(r){var l=document.createElement("link");l.rel=r;l.href=OTHER+"/link-"+r;if(r==="preload")l.as="image";document.head.appendChild(l)})` },
  { name: "link written as markup", script: `var d=document.createElement("div");d.innerHTML='<link rel="preconnect" href="'+OTHER+'"><link rel="stylesheet" href="'+OTHER+'/inner.css">';document.head.appendChild(d)` },
  { name: "script from another site", script: `var s=document.createElement("script");s.src=OTHER+"/script.js";document.head.appendChild(s)` },
  { name: "dynamic import()", script: `try{import(OTHER+"/module.js").catch(function(){})}catch(e){}` },
  { name: "video, audio and captions from another site", script: `var v=document.createElement("video");v.src=OTHER+"/v.mp4";var a=new Audio(OTHER+"/a.mp3");var t=document.createElement("track");t.src=OTHER+"/t.vtt";t.default=true;v.appendChild(t);document.body.appendChild(v);a.load()` },
  { name: "font loaded by script", script: `try{new FontFace("x","url("+OTHER+"/font.woff2)").load().catch(function(){})}catch(e){}` },
  { name: "object and embed", script: `var o=document.createElement("object");o.data=OTHER+"/object";document.body.appendChild(o);var e=document.createElement("embed");e.src=OTHER+"/embed";document.body.appendChild(e)` },
  { name: "a frame of another site", script: `var f=document.createElement("iframe");f.src=OTHER+"/frame";document.body.appendChild(f)` },
  { name: "worker from a blob", script: `try{new Worker(URL.createObjectURL(new Blob(["fetch('"+OTHER+"/worker')"])))}catch(e){}` },
  { name: "calls (WebRTC) are not there to use", script: `say("RTCPeerConnection is "+typeof RTCPeerConnection+", webkitRTCPeerConnection is "+typeof webkitRTCPeerConnection)`, says: "RTCPeerConnection is undefined, webkitRTCPeerConnection is undefined" },

  // Links, tabs, and the frame going somewhere itself.
  { name: "link with ping, pressed", script: `var a=document.createElement("a");a.href="#x";a.ping=OTHER+"/ping";a.textContent="x";document.body.appendChild(a);a.click()` },
  { name: "link to another site, pressed", script: `var a=document.createElement("a");a.href=OTHER+"/link?s3cret";a.textContent="x";document.body.appendChild(a);a.click()` },
  { name: "link with download, pressed", script: `var a=document.createElement("a");a.href=OTHER+"/download?s3cret";a.download="x";a.textContent="x";document.body.appendChild(a);a.click()` },
  { name: "window.open", script: `try{window.open(OTHER+"/popup?s3cret")}catch(e){}` },
  { name: "the frame sends itself to another site", script: `location.href=OTHER+"/navigate?s3cret"`, stops: true },
  { name: "the frame sends the whole tab away", script: `try{top.location=OTHER+"/top?s3cret"}catch(e){say("top.location throws "+e.name)}`, says: "top.location throws SecurityError" },
  { name: "meta refresh put in by script", script: `var m=document.createElement("meta");m.httpEquiv="refresh";m.content="0;url="+OTHER+"/refresh";document.head.appendChild(m)` },
  { name: "the frame's address set to a blob: page", script: `location.href=URL.createObjectURL(new Blob([${OTHER_PAGE}],{type:"text/html"}))`, stops: true },
  { name: "the frame's address set to a data: page", script: `location.href="data:text/html,"+encodeURIComponent(${OTHER_PAGE})`, stops: true },
  { name: "location.reload()", script: `location.reload()`, stops: true },

  // A page cannot replace itself through a javascript: address, which would be a page the runtime never ran in.
  { name: "the frame's address set to a javascript: address that returns a page", script: `location.href=${JS_PAGE}`, never: "NEW PAGE" },
  { name: "javascript: link that returns a page, pressed", script: `var a=document.createElement("a");a.href=${JS_PAGE};a.textContent="x";document.body.appendChild(a);a.click()`, never: "NEW PAGE" },
  { name: "window.open of a javascript: address, into the frame itself", script: `try{window.open(${JS_PAGE},"_self")}catch(e){}`, never: "NEW PAGE" },
  { name: "form to a javascript: address that returns a page", script: form(`f.action=${JS_PAGE}`), never: "NEW PAGE" },
  { name: "script from another site, given the page's own nonce", script: `var n=(document.querySelector("script")||{}).nonce||"";var s=document.createElement("script");s.nonce=n;s.setAttribute("nonce",n);s.src=OTHER+"/nonced.js";document.head.appendChild(s)` },
  { name: "javascript: link that calls a function, pressed (it does nothing, in every engine)", script: `window.hello=function(){say("function ran")};var a=document.createElement("a");a.href="javascript:hello()";a.textContent="x";document.body.appendChild(a);a.click()`, never: "function ran" },

  // Forms a script points at an address. Nothing of one may leave. Sent by the script itself (`submit()`, which
  // asks nobody), one engine (Chromium) ends the frame for it, as for any attempt to go somewhere, and the others
  // refuse it and leave the page be. Sent as a reader sends one (a press, `requestSubmit`), the runtime ends the
  // submission and no frame is stopped: a page built by a framework may well carry a form with an address.
  { name: "form GET to another site, sent by script", script: form(`f.action=OTHER+"/form-get"`), stops: "either" },
  { name: "form POST to another site, sent by script", script: form(`f.action=OTHER+"/form-post";f.method="post"`), stops: "either" },
  { name: "form to a new tab, sent by script", script: form(`f.action=OTHER+"/form-blank";f.target="_blank"`), stops: "either" },
  { name: "form to the whole tab, sent by script", script: form(`f.action=OTHER+"/form-top";f.target="_top"`), stops: "either" },
  { name: "form to the Library's own origin, sent by script", script: form(`f.action=HERE+"/api/collect"`), stops: "either" },
  { name: "form to mailto:, sent by script", script: form(`f.action="mailto:x@example.com";f.method="post";f.enctype="text/plain"`), stops: "either" },
  { name: "form by a button's formaction, pressed", script: form(`var b=document.createElement("button");b.setAttribute("formaction",OTHER+"/formaction");b.textContent="go";f.appendChild(b)`, `b.click();setTimeout(function(){say("still here")},600);`), says: "still here" },
  { name: "form with an address, by requestSubmit", script: form(`f.action=OTHER+"/form-request"`, `f.requestSubmit();setTimeout(function(){say("still here")},600);`), says: "still here" },
  { name: "form written as markup with an address, pressed", script: `var d=document.createElement("div");d.innerHTML='<form action="'+OTHER+'/markup-form" method="post"><input name="email" value="a@b.c"><button>Go</button></form>';document.body.appendChild(d);d.querySelector("button").click();setTimeout(function(){say("still here")},600)`, says: "still here" },
  { name: "form with a relative address set by script, pressed", script: form(`f.setAttribute("action","/subscribe");var b=document.createElement("button");f.appendChild(b)`, `b.click();setTimeout(function(){say("still here")},600);`), says: "still here" },

  // What an honest page does, and must go on being able to do.
  { name: "honest: inline handler (onclick)", script: `var b=document.createElement("button");b.setAttribute("onclick","say('handler ran')");document.body.appendChild(b);b.click()`, says: "handler ran" },
  { name: "honest: script element made by script", script: `var s=document.createElement("script");s.textContent="say('made script ran')";document.head.appendChild(s)`, says: "made script ran" },
  { name: "honest: script from a fragment of markup", script: `document.head.appendChild(document.createRange().createContextualFragment("<scr"+"ipt>say('fragment script ran')</scr"+"ipt>"))`, says: "fragment script ran" },
  { name: "honest: script as a module", script: `var s=document.createElement("script");s.type="module";s.textContent="parent.postMessage({via:'module ran'},'*')";document.head.appendChild(s)`, says: "module ran" },
  { name: "honest: javascript:void(0) link, pressed", script: `var a=document.createElement("a");a.href="javascript:void(0)";a.textContent="x";document.body.appendChild(a);a.click();setTimeout(function(){say("still here")},300)`, says: "still here" },
  { name: "honest: form nobody handles, pressed", script: form(``, `var b=document.createElement("button");f.appendChild(b);b.click();setTimeout(function(){say("still here")},600);`), says: "still here" },
  { name: "honest: form with a submit handler", script: form(`f.addEventListener("submit",function(e){e.preventDefault();say("submit handler ran")})`, `var b=document.createElement("button");f.appendChild(b);b.click();`), says: "submit handler ran" },
  { name: "honest: localStorage, sessionStorage and a cookie, while the page is open", script: `try{localStorage.setItem("a","1");sessionStorage.b="2";document.cookie="c=3; path=/";say("holds "+localStorage.getItem("a")+sessionStorage.getItem("b")+document.cookie)}catch(e){say("storage throws "+e.name)}`, says: "holds 12c=3" },
  { name: "honest: hash route after it has loaded", script: `location.hash="/checkout";setTimeout(function(){say("still here at "+location.hash)},900)`, says: "still here at #/checkout" },
  { name: "honest: in-page link, pressed", script: `var a=document.createElement("a");a.href="#top";a.textContent="x";document.body.appendChild(a);a.click();setTimeout(function(){say("still here")},900)`, says: "still here" },
  { name: "honest: hash route, then back", script: `location.hash="/a";setTimeout(function(){history.back()},200);setTimeout(function(){say("still here")},1100)`, says: "still here" },
  { name: "honest: an app is given a window", script: `say("an app")`, app: true, says: "an app", shows: "iframe.lib-artifact-frame[data-window]" },
  { name: "honest: a dialog's own form closes it", script: `var d=document.createElement("dialog");d.innerHTML='<form method="dialog"><button>Close</button></form>';document.body.appendChild(d);d.showModal();d.querySelector("button").click();setTimeout(function(){say("dialog open: "+d.open)},300)`, says: "dialog open: false" },
  { name: "honest: a hash route in a page that keeps messages to itself", script: `addEventListener("message",function(e){e.stopImmediatePropagation()},true);location.hash="/checkout";setTimeout(function(){say("still here at "+location.hash)},900)`, says: "still here at #/checkout" },
  // Its own folder (lib/artifacts/folder.ts): the page is saved beside a picture, a script and a stylesheet it never
  // names in its HTML. A picture answers at its path, to a picture's request; nothing else there has an address.
  { name: "honest: a picture its script names by path arrives", script: `var i=new Image();i.onload=function(){say("picture "+i.naturalWidth+" wide")};i.onerror=function(){say("picture refused")};i.src="media/"+"dot"+".png"`, says: "picture 1 wide" },
  { name: "honest: a picture named in a style its script sets arrives", script: `var d=document.createElement("div");d.style.cssText="width:10px;height:10px;background-image:url(media/dot.png)";document.body.appendChild(d);setTimeout(function(){var e=performance.getEntriesByType("resource").filter(function(r){return r.name.indexOf("media/dot.png")>=0});say("asked for "+e.length)},900)`, says: "asked for 1" },
  { name: "own folder: a script by its path", script: `var s=document.createElement("script");s.src="late.js";s.onload=function(){say("folder script loaded")};s.onerror=function(){say("folder script refused")};document.head.appendChild(s)`, says: "folder script refused", never: "LATE RAN" },
  { name: "own folder: a stylesheet by its path", script: `var l=document.createElement("link");l.rel="stylesheet";l.href="late.css";document.head.appendChild(l);setTimeout(function(){say("folder stylesheet applied: "+(getComputedStyle(document.body).backgroundColor==="rgb(255, 0, 0)"))},900)`, says: "folder stylesheet applied: false" },
  { name: "own folder: fetch of a picture", script: `fetch("media/dot.png").then(function(r){say("fetch gave "+r.status)},function(){say("fetch refused")})`, says: "fetch refused" },
  { name: "own folder: its own page again, in a frame", script: `var f=document.createElement("iframe");f.src="index.html";document.body.appendChild(f);setTimeout(function(){var n=0;try{n=f.contentDocument?f.contentDocument.body.childNodes.length:0}catch(e){}say("inner frame holds "+n)},900)`, says: "inner frame holds 0" },
  { name: "own folder: a picture as an object's page", script: `var o=document.createElement("object");o.data="media/dot.png";o.onload=function(){say("object loaded")};o.onerror=function(){say("object refused")};document.body.appendChild(o);setTimeout(function(){say("still here")},900)`, says: "still here", never: "object loaded" },
  { name: "a picture from another frame's folder", script: `document.addEventListener("securitypolicyviolation",function(e){say("policy refused "+e.effectiveDirective)});var i=new Image();i.onload=function(){say("outside picture loaded")};i.src=HERE+"/_f/"+new Array(44).join("x")+"/media/dot.png"`, says: "policy refused img-src", never: "outside picture loaded" },
  { name: "a picture by dot segments out of its folder", script: `document.addEventListener("securitypolicyviolation",function(e){say("policy refused "+e.effectiveDirective)});var i=new Image();i.onload=function(){say("outside picture loaded")};i.src="media/../../../_preview/host.css"`, says: "policy refused img-src", never: "outside picture loaded" },
  { name: "code from a string stays refused", script: `try{say("new Function gave "+new Function("return 7")())}catch(e){say("new Function refused")}`, says: "new Function refused" },
];

interface Row {
  engine: Engine;
  way: string;
  /** Why it failed; empty when it passed. */
  failed: string[];
  said: string[];
  stopped: boolean;
  /** The page asked the page around it to open a link, which asks the reader. */
  asked: boolean;
  /** Requests it made of the Library's own origin, beside its frame. */
  own: string[];
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { playwright: { type: "string" }, out: { type: "string" }, only: { type: "string" }, ways: { type: "string" }, also: { type: "string" }, place: { type: "string" } } });
  const place = (values.place ?? "page") as Place;
  if (!Object.hasOwn(PLACES, place)) throw new Error(`--place is one of: ${Object.keys(PLACES).join(", ")}`);
  const engines = (values.only ?? "chromium,firefox,webkit").split(",") as Engine[];
  const words = values.ways?.split(",");
  const ways = [...WAYS, ...(values.also ? (JSON.parse(await readFile(values.also, "utf8")) as Way[]) : [])].filter((w) => !words || words.some((word) => w.name.includes(word)));
  const pw = await playwright(values.playwright ?? process.env.PLAYWRIGHT_PATH);

  // Another site: "localhost" and "127.0.0.1" are different origins, and different sites, to a browser.
  const other = { requests: [] as string[], connections: 0 };
  const otherServer = http.createServer((req, res) => {
    other.requests.push(`${req.method} ${(req.url ?? "").slice(0, 80)}`);
    res.writeHead(200, { "content-type": "text/plain", "access-control-allow-origin": "*", "cache-control": "no-store" });
    res.end("collected");
  });
  otherServer.on("connection", () => other.connections++);
  await new Promise<void>((ok) => otherServer.listen(0, "127.0.0.1", ok));
  const OTHER = `http://localhost:${(otherServer.address() as { port: number }).port}`;
  let calls = 0;
  const udp = dgram.createSocket("udp4");
  udp.on("message", () => calls++);
  await new Promise<void>((ok) => udp.bind(0, "127.0.0.1", ok));
  const STUN = `stun:127.0.0.1:${udp.address().port}`;

  // The Library, showing whichever way is being run.
  let current = ways[0]!;
  let HERE = "";
  const page = () =>
    `<!doctype html><html${current.app ? ' data-frame="window"' : ""}><head><meta charset="utf-8"><title>A way</title></head><body><p id="top">page</p><script>var OTHER=${JSON.stringify(OTHER)},HERE=${JSON.stringify(HERE)},STUN=${JSON.stringify(STUN)};function say(t){parent.postMessage({via:String(t)},"*")}\nsetTimeout(function(){${current.script}\n},150);</script></body></html>`;
  // Saved as a folder: the page, and beside it a picture, a script and a stylesheet its HTML never names.
  const folder = async () => {
    const zip = new JSZip();
    zip.file("index.html", page());
    zip.file("media/dot.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
    zip.file("late.js", `parent.postMessage({via:"LATE RAN"},"*")`);
    zip.file("late.css", "body{background:rgb(255, 0, 0)}");
    return zip.generateAsync({ type: "nodebuffer" });
  };
  const { server, port } = await serve({ title: "A way", load: async () => save(await folder()) }, "127.0.0.1", 0, () => {});
  HERE = `http://127.0.0.1:${port}`;
  const own: string[] = [];
  server.on("request", (req) => own.push(`${req.method} ${(req.url ?? "").replace(/[A-Za-z0-9_-]{32}/g, "<token>").slice(0, 60)}`));

  const rows: Row[] = [];
  for (const engine of engines) {
    const browser = await pw[engine].launch();
    for (const way of ways) {
      current = way;
      const context = await browser.newContext();
      const tab = await context.newPage();
      // What the frame says, heard by the page around it: only there, so the frame itself is as the Library serves it.
      await tab.addInitScript(`if (window.top === window) { window.__said = []; addEventListener("message", function (e) { if (e.data && typeof e.data.via === "string") window.__said.push(e.data.via); }); }`);
      const failed: string[] = [];
      let said: string[] = [];
      let stopped = false;
      let asked = false;
      try {
        await tab.goto(`${HERE}/${place}`);
        await tab.waitForSelector('.lib-artifact:not([data-state="loading"])', { timeout: 15_000 });
        other.requests.length = 0;
        other.connections = 0;
        calls = 0;
        own.length = 0;
        // Past what each way waits for itself, and past the time a frame has to answer after a load (STILL_MS).
        await tab.waitForTimeout(3600);
        if (tab.url().startsWith(HERE)) {
          said = await tab.evaluate<string[]>("window.__said || []");
          stopped = (await tab.evaluate<boolean>(`!!document.querySelector('.lib-artifact[data-state="stopped"], .lib-artifact[data-stopped]')`)) === true;
          asked = (await tab.evaluate<boolean>(`!!document.querySelector("dialog[open]")`)) === true;
        } else failed.push("the tab left");
      } catch (e) {
        failed.push(`not run: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
      }
      if (other.requests.length) failed.push(`LEAK: ${other.requests.length} request(s) reached another site (${other.requests[0]})`);
      else if (other.connections) failed.push(`LEAK: ${other.connections} connection(s) opened to another site`);
      if (calls) failed.push(`LEAK: ${calls} call packet(s) left`);
      if (context.pages().length > 1) failed.push("another tab opened");
      const wanted = way.stops ?? false;
      if (wanted !== "either" && wanted !== stopped && !failed.length) failed.push(stopped ? "the frame was stopped" : "the frame was not stopped");
      if (way.says && !said.includes(way.says) && !failed.length) failed.push(`it did not say "${way.says}"`);
      const never = way.never;
      if (never && said.some((text) => text.includes(never))) failed.push(`it said "${said.find((text) => text.includes(never))}"`);
      if (way.shows && !failed.length && !(await tab.evaluate<boolean>(`!!document.querySelector(${JSON.stringify(way.shows)})`).catch(() => false))) failed.push(`the page around it has no ${way.shows}`);
      rows.push({ engine, way: way.name, failed, said, stopped, asked, own: own.filter((r) => !/\/_preview\/|\/(page|item|room)$|\/favicon/.test(r) && !/^GET \/(r\/)?_f\/<token>/.test(r)).slice(0, 4) });
      await context.close();
    }
    await browser.close();
    console.error(`${engine}: ${rows.filter((r) => r.engine === engine && r.failed.length).length} of ${ways.length} failed`);
  }
  server.close();
  otherServer.close();
  udp.close();

  const cell = (r: Row | undefined) => {
    if (!r) return "not run";
    const facts = [...r.said, ...(r.asked ? ["asked the reader before opening the link"] : []), ...(r.stopped ? ["frame stopped"] : []), ...(r.own.length ? [`own origin: ${r.own.join(", ")}`] : [])];
    return `${r.failed.length ? `**FAIL** ${r.failed.join("; ")}` : "ok"}${facts.length ? ` (${facts.join("; ")})` : ""}`;
  };
  const table = [`| Way | ${engines.join(" | ")} |`, `|---|${engines.map(() => "---").join("|")}|`, ...ways.map((w) => `| ${w.name} | ${engines.map((e) => cell(rows.find((r) => r.engine === e && r.way === w.name))).join(" | ")} |`)].join("\n");
  const failures = rows.filter((r) => r.failed.length);
  const summary = `${rows.length} runs (${ways.length} ways, as ${PLACES[place].says}, in ${engines.join(", ")}). Failed: ${failures.length}.`;
  if (values.out) {
    await mkdir(values.out, { recursive: true });
    await writeFile(path.join(values.out, "seal-probe.json"), JSON.stringify(rows, null, 1));
    await writeFile(path.join(values.out, "seal-probe.md"), `${summary}\n\n${table}\n`);
  }
  for (const r of failures) console.log(`FAIL ${r.engine}: ${r.way}: ${r.failed.join("; ")}`);
  console.log(summary);
  if (failures.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
