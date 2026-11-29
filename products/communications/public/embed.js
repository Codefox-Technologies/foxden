/* Culpeo Agent website widget: <script src="https://<instance>/embed.js" data-inbox="general" async></script> */
(function () {
  "use strict";
  var script = document.currentScript || document.querySelector('script[data-inbox][src*="/embed.js"]');
  if (!script) return;
  // A live second copy does nothing; an orphan (host removed) is replaced.
  if (window.Culpeo && window.Culpeo.__loaded) {
    if (window.Culpeo.host && window.Culpeo.host.isConnected) {
      console.warn("Culpeo: embed.js is already on this page; the second copy does nothing.");
      return;
    }
    window.Culpeo.destroy();
  }
  var inbox = script.getAttribute("data-inbox") || "";
  var origin;
  try { origin = new URL(script.getAttribute("src"), location.href).origin; } catch (e) { return; }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(inbox)) {
    console.warn("Culpeo: data-inbox is missing or is not an inbox slug.");
    return;
  }
  // The panel's retry deadline; data-timeout is test-only.
  var TIMEOUT_MS = parseInt(script.getAttribute("data-timeout"), 10) || 20000;
  var CSS = ":host{all:initial}.root{position:fixed;z-index:2147483000;bottom:max(20px,env(safe-area-inset-bottom));font-family:system-ui,sans-serif}" +
    ".right{right:max(20px,env(safe-area-inset-right))}.left{left:max(20px,env(safe-area-inset-left))}" +
    ".launcher{width:56px;height:56px;border-radius:50%;border:0;cursor:pointer;background:var(--accent);color:var(--ink);box-shadow:0 8px 24px #00000038;display:grid;place-items:center;position:relative}" +
    ".launcher:focus-visible{outline:3px solid var(--ink);outline-offset:2px}.launcher svg{width:26px;height:26px}" +
    ".badge{position:absolute;top:-4px;right:-4px;min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:#d93025;color:#fff;font:600 12px/20px system-ui,sans-serif;text-align:center}" +
    ".panel{position:absolute;bottom:72px;width:380px;height:min(640px,calc(100vh - 112px));border-radius:16px;overflow:hidden;box-shadow:0 16px 48px #00000040;background:#fff}" +
    ".right .panel{right:0}.left .panel{left:0}.panel iframe{border:0;width:100%;height:100%;display:block}" +
    ".status{position:absolute;width:0;height:0;border:0}" +
    ".retry{position:absolute;inset:0;display:grid;place-content:center;gap:12px;padding:24px;text-align:center;background:#fff;color:#1a1a1a}.retry p{margin:0}" +
    ".retry button{border:0;border-radius:8px;padding:10px 18px;font:600 14px system-ui,sans-serif;background:var(--accent);color:var(--ink);cursor:pointer}.retry button:focus-visible{outline:3px solid var(--accent);outline-offset:2px}" +
    // Full screen on a phone, so the open panel's own close button stands in for the launcher, which would sit on the composer.
    "@media (max-width:479px){.panel{position:fixed;inset:0;width:auto;height:auto;border-radius:0}.root[data-open] .launcher{display:none}}" +
    "@media (prefers-reduced-motion:no-preference){.launcher{transition:transform .15s}.launcher:hover{transform:scale(1.05)}}";
  // Nodes, never markup: Trusted Types is unaffected.
  function svg(d) {
    var ns = "http://www.w3.org/2000/svg";
    var s = document.createElementNS(ns, "svg"), path = document.createElementNS(ns, "path");
    var a = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" };
    for (var k in a) s.setAttribute(k, a[k]);
    path.setAttribute("d", d);
    s.append(path);
    return s;
  }
  function el(tag) { return document.createElement(tag); }
  function chatIcon() { return svg("M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"); }
  function closeIcon() { return svg("M18 6 6 18M6 6l12 12"); }

  // Token mode only: the session, keyed by instance and inbox.
  var storageKey = "culpeo:" + origin + ":" + inbox;
  var memoryToken = null;
  function storedToken() {
    try {
      var raw = localStorage.getItem(storageKey);
      if (!raw) return null;
      var v = JSON.parse(raw);
      if (v && typeof v.token === "string" && (!v.expiresAt || Date.parse(v.expiresAt) > Date.now())) return v.token;
      localStorage.removeItem(storageKey);
    } catch (e) {}
    return null;
  }
  function storeSession(s) {
    memoryToken = s && s.token ? s.token : null;
    try {
      if (memoryToken) localStorage.setItem(storageKey, JSON.stringify({ token: s.token, sessionId: s.sessionId, expiresAt: s.expiresAt }));
      else localStorage.removeItem(storageKey);
    } catch (e) {}
  }
  function token() { return storedToken() || memoryToken; }

  var host = el("div");
  host.setAttribute("data-culpeo", inbox);
  var shadow = host.attachShadow({ mode: "open" });
  // CSSOM is outside the site's style-src; the inline element is the fallback.
  try {
    var sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    shadow.adoptedStyleSheets = [sheet];
  } catch (e) {
    var style = el("style");
    style.textContent = CSS;
    shadow.append(style);
  }
  var root = document.createElement("div");
  root.className = "root right";
  shadow.append(root);

  function makeFrame(path, kind) {
    var f = document.createElement("iframe");
    f.src = origin + "/embed/" + inbox + path;
    f.setAttribute("referrerpolicy", "strict-origin");
    if (kind === "status") { f.className = "status"; f.setAttribute("aria-hidden", "true"); f.tabIndex = -1; f.title = "Chat status"; }
    else f.title = "Chat";
    return f;
  }
  var statusFrame = makeFrame("/status", "status");
  var chatFrame = null, launcher = null, badge = null, panel = null, deadline = null, look = null;
  var open = false, ready = false, chatReady = false, unread = 0, greeted = {};
  // Every document/window listener carries this signal; destroy() aborts it.
  var aborter = new AbortController(), signal = aborter.signal, timers = [];

  function post(frame, message) {
    if (frame && frame.contentWindow) frame.contentWindow.postMessage(message, origin);
  }
  function onload(frame, kind) { frame.addEventListener("load", function () { greet(frame, kind); }); }
  // hello is resent until ready or the frame is replaced; a refused frame never answers.
  function greet(frame, kind) {
    var started = Date.now();
    var timer = setInterval(function () {
      if (greeted[kind] || (kind === "chat" && frame !== chatFrame)) { clearInterval(timer); return; }
      // 15 s, so the reason is in the console well inside the 20 s a site owner is told to wait for it.
      if (kind === "status" && Date.now() - started > 15000) {
        clearInterval(timer);
        console.warn("Culpeo: the chat could not be shown on " + location.origin + ". Add this origin under Settings › Website widget on " + origin + ".");
        return;
      }
      var t = token();
      post(frame, t ? { type: "hello", token: t } : { type: "hello" });
    }, 250);
    timers.push(timer);
  }

  // The launcher's words, each with its default for a status document from before them; a $ in a title stays literal.
  function word(k, d) { return (look.copy && look.copy[k]) || d; }
  function fill(s, v) { return s.replace(/\{(title|count)\}/g, function () { return v; }); }
  function label() { return fill(open ? word("launcherCloseLabel", "Close chat with {title}") : word("launcherOpenLabel", "Open chat with {title}"), look.title); }
  function paint(l) {
    look = l;
    root.className = "root " + (l.position === "left" ? "left" : "right");
    root.style.setProperty("--accent", l.accent);
    root.style.setProperty("--ink", l.ink);
    if (launcher) { relabel(); return; }
    launcher = el("button");
    launcher.type = "button";
    launcher.className = "launcher";
    expand("false");
    relabel();
    badge = el("span");
    badge.className = "badge";
    badge.setAttribute("role", "status");
    badge.setAttribute("aria-live", "polite");
    launcher.replaceChildren(chatIcon(), badge);
    launcher.addEventListener("click", toggle);
    launcher.addEventListener("pointerenter", warm);
    launcher.addEventListener("focus", warm);
    panel = el("div");
    panel.className = "panel";
    panel.hidden = true;
    root.append(panel);
    root.append(launcher);
    ready = true;
    setBadge(unread);
  }
  function relabel() { launcher.setAttribute("aria-label", label()); }
  function expand(v) { launcher.setAttribute("aria-expanded", v); }
  function setBadge(count) {
    unread = count;
    if (!badge) return;
    badge.hidden = open || count < 1;
    badge.textContent = count > 9 ? "9+" : String(count);
    badge.setAttribute("aria-label", count === 1 ? word("unreadOneLabel", "1 unread reply") : fill(word("unreadManyLabel", "{count} unread replies"), count));
  }
  // Past the deadline: a line over the panel and a retry that recreates the frame; a late ready clears it.
  var retry = null;
  function failed() {
    if (retry) return;
    retry = el("div");
    retry.className = "retry";
    var line = el("p");
    line.textContent = word("loadFailedLine", "The chat did not load.");
    var again = el("button");
    again.type = "button";
    again.textContent = word("loadRetryLabel", "Try again");
    again.addEventListener("click", function () {
      retry.remove();
      retry = null;
      clearTimeout(deadline);
      if (chatFrame) chatFrame.remove();
      chatFrame = null;
      chatReady = false;
      greeted.chat = false;
      warm();
    });
    retry.append(line, again);
    panel.append(retry);
  }
  // Early on intent, silent until open; the deadline runs from creation, so a stalled load still gets a retry.
  function warm() {
    if (chatFrame) return;
    chatFrame = makeFrame("", "chat");
    panel.append(chatFrame);
    onload(chatFrame, "chat");
    deadline = setTimeout(failed, TIMEOUT_MS);
  }
  function show() {
    if (!ready || open) return;
    warm();
    open = true;
    panel.hidden = false;
    root.setAttribute("data-open", "");
    expand("true");
    launcher.replaceChildren(closeIcon(), badge);
    relabel();
    if (chatReady) { setBadge(0); openChat(); }
    chatFrame.focus();
  }
  function hide() {
    if (!open) return;
    open = false;
    asked = "";
    panel.hidden = true;
    root.removeAttribute("data-open");
    expand("false");
    launcher.replaceChildren(chatIcon(), badge);
    relabel();
    post(chatFrame, { type: "close" });
    launcher.focus();
  }
  function toggle() { if (open) hide(); else show(); }
  // A suggested question opens the panel; the latest waits for a ready frame.
  var asked = "";
  function ask(text) {
    if (typeof text !== "string" || !(text = text.trim())) return;
    asked = text.slice(0, 500);
    if (open && chatReady) openChat();
    else show();
  }
  // The status frame sleeps only once the chat frame has taken over.
  function openChat() {
    post(chatFrame, { type: "open" });
    if (asked) { post(chatFrame, { type: "ask", text: asked }); asked = ""; }
    post(statusFrame, { type: "sleep" });
  }

  // Once per instance; never take a replacement's API away.
  var api = { open: show, close: hide, toggle: toggle, ask: ask, destroy: destroy, host: host, __loaded: true }, destroyed = false;
  function destroy() {
    if (destroyed) return;
    destroyed = true;
    aborter.abort();
    timers.forEach(clearInterval);
    clearTimeout(deadline);
    host.remove();
    if (window.Culpeo === api) delete window.Culpeo;
  }

  window.addEventListener("message", function (ev) {
    if (ev.origin !== origin) return;
    var fromChat = chatFrame && ev.source === chatFrame.contentWindow;
    if (ev.source !== statusFrame.contentWindow && !fromChat) return;
    var m = ev.data || {};
    if (m.type === "ready" && m.launcher) {
      greeted[fromChat ? "chat" : "status"] = true;
      if (fromChat) { chatReady = true; clearTimeout(deadline); if (retry) { retry.remove(); retry = null; } if (open) openChat(); }
      paint(m.launcher);
    } else if (m.type === "session") {
      // Once ready, the chat frame owns the session: a late status-frame clear cannot erase it.
      if (fromChat || !chatReady) storeSession(m.token ? m : null);
    } else if (m.type === "unread" && typeof m.count === "number") {
      setBadge(m.count);
    } else if (m.type === "close" && fromChat) {
      hide();
    }
  }, { signal: signal });
  // No focus trap: the site's own controls stay reachable.
  document.addEventListener("keydown", function (ev) { if (ev.key === "Escape" && open) hide(); }, { signal: signal });

  onload(statusFrame, "status");
  root.append(statusFrame);
  (document.body || document.documentElement).append(host);

  window.Culpeo = api;
})();
