/**
 * The script every artifact frame runs first. The policies (csp.ts) close every network channel but these,
 * which only a script can.
 * - WebRTC: ICE traffic is under no content security policy, and no browser honours CSP's `webrtc
 * 'block'`, so the constructors are deleted. A child realm cannot bring them back: it is another opaque
 * origin.
 * - Link hints: WebKit opens a connection for `<link rel=preconnect>` whatever the policy says, so every
 * way a node or markup reaches the document is wrapped, and `link`, `meta` and `base` are taken out first.
 * Markup is parsed into a detached copy, where a link connects nothing. `document.write` is off.
 * - Forms: a submission nobody in the page handled is ended here, after the page's own handlers, since a
 * target its script set would get the frame ended. A dialog's own form is let be.
 * - Storage and cookies throw in an opaque origin, so each gets a stand-in in the page's own memory.
 * - The frame's key arrives as its `name`, is read before the artifact runs and wiped, and answers
 * `library:still`: a page that replaced the one served could not answer.
 * - Each script element the page's own script adds is given the nonce (csp.ts).
 * - The reader's fields are taken only from the parent's message. A link, an item or a question is only
 * asked for: the page around it decides (runtime-room.ts).
 * - `<html data-frame="window">` asks for a frame the size of the screen and reports no heights.
 * Everything it relies on is captured before the artifact runs, and what it replaces is made
 * unconfigurable, so the artifact can neither undo it nor feed it lookalikes.
 */

import { ROOM_RUNTIME } from "./runtime-room";

/**
 * How tall the frame's content is, as source the runtime runs. The document's scroll height is never less
 * than the frame, so alone it can only make a frame taller. Where the document does not overflow, the
 * content ends where its body ends. A body that fills its frame (`min-height: 100vh`) says nothing, so
 * there it is measured by the lowest edge of what is in the body, believed only when clearly shorter than
 * the frame (`CONTENT_SLACK`), or the frame would ask for one height, then the other. A whole number from
 * 1 to a million, which is all the page accepts.
 */
const CONTENT_SLACK = 48;
const CONTENT_HEIGHT = `function (D, W) {
  var el = D.documentElement, body = D.body, full = Math.ceil(el.scrollHeight) || 0, h = full;
  if (body && full <= Math.ceil(W.innerHeight) + 1) {
    var y = W.scrollY || 0, style = null, num = function (v) { return parseFloat(v) || 0; };
    try { style = W.getComputedStyle(body); } catch (e) {}
    var margin = style ? num(style.marginBottom) : 0;
    var ends = Math.ceil(body.getBoundingClientRect().bottom + y + margin);
    if (ends > 0 && ends < full) h = ends;
    else {
      try {
        var range = D.createRange();
        range.selectNodeContents(body);
        var low = range.getBoundingClientRect().bottom, last = body.lastElementChild;
        while (last && /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(last.tagName)) last = last.previousElementSibling;
        if (last) {
          // The margin under the last thing in the page, which may be its last child's, collapsed through it.
          var edge = last.getBoundingClientRect().bottom, gap = 0;
          for (var at = last, depth = 0; at && depth < 6; at = at.lastElementChild, depth++) gap = Math.max(gap, num(W.getComputedStyle(at).marginBottom));
          low = Math.max(low, edge + gap);
        }
        var under = style ? num(style.paddingBottom) + num(style.borderBottomWidth) : 0;
        var holds = Math.ceil(low + y + under + margin);
        if (low > 0 && holds + ${CONTENT_SLACK} < full) h = holds;
      } catch (e) {}
    }
  }
  return Math.max(1, Math.min(1000000, Math.round(h) || 1));
}`;

export function runtimeScript(parentOrigin: string): string {
  return `(function () {
"use strict";
var W = window, D = document, PARENT = W.parent, ORIGIN = ${JSON.stringify(parentOrigin)};
var apply = Reflect.apply, defineProperty = Object.defineProperty, getDesc = Object.getOwnPropertyDescriptor, later = W.setTimeout;
var NodeP = Node.prototype, ElP = Element.prototype, DocP = Document.prototype, FragP = DocumentFragment.prototype;
var rectOf = ElP.getBoundingClientRect, shownOf = ElP.checkVisibility, attrOf = ElP.getAttribute;
var KEY = ""; try { KEY = String(W.name || ""); W.name = ""; } catch (e) {}
var NONCE = ""; try { NONCE = (D.currentScript && D.currentScript.nonce) || ""; } catch (e) {}
var WINDOWED = false; try { WINDOWED = D.documentElement.getAttribute("data-frame") === "window"; } catch (e) {}

["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection"].forEach(function (k) {
  try { delete W[k]; } catch (e) {}
  try { if (k in W) defineProperty(W, k, { value: undefined, writable: false, configurable: false }); } catch (e) {}
});

(function () {
  var own = Object.prototype.hasOwnProperty;
  function memory() {
    var held = new Map();
    var api = {
      getItem: function (k) { k = String(k); return held.has(k) ? held.get(k) : null; },
      setItem: function (k, v) { held.set(String(k), String(v)); },
      removeItem: function (k) { held.delete(String(k)); },
      clear: function () { held.clear(); },
      key: function (i) { var keys = Array.from(held.keys()); i = Number(i) || 0; return i >= 0 && i < keys.length ? keys[i] : null; }
    };
    return new Proxy({}, {
      get: function (t, k) { if (k === "length") return held.size; if (typeof k !== "string") return undefined; if (own.call(api, k)) return api[k]; return held.has(k) ? held.get(k) : undefined; },
      set: function (t, k, v) { if (typeof k === "string") held.set(k, String(v)); return true; },
      has: function (t, k) { return k === "length" || (typeof k === "string" && (own.call(api, k) || held.has(k))); },
      deleteProperty: function (t, k) { if (typeof k === "string") held.delete(k); return true; },
      ownKeys: function () { return Array.from(held.keys()); },
      getOwnPropertyDescriptor: function (t, k) { return typeof k === "string" && held.has(k) ? { value: held.get(k), writable: true, enumerable: true, configurable: true } : undefined; }
    });
  }
  ["localStorage", "sessionStorage"].forEach(function (name) {
    var store = memory();
    try { defineProperty(W, name, { get: function () { return store; }, configurable: false, enumerable: true }); } catch (e) {}
  });
  try {
    var jar = new Map();
    defineProperty(Document.prototype, "cookie", {
      get: function () { return Array.from(jar).map(function (p) { return p[0] + "=" + p[1]; }).join("; "); },
      set: function (v) { var pair = String(v).split(";")[0], at = pair.indexOf("="); if (at > 0) jar.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim()); },
      configurable: false
    });
  } catch (e) {}
})();

var getter = function (proto, name) { var d = getDesc(proto, name); return d && d.get; };
var nodeTypeOf = getter(NodeP, "nodeType"), localNameOf = getter(ElP, "localName"), parentOf = getter(NodeP, "parentNode");
var childNodesOf = getter(NodeP, "childNodes"), lengthOf = getter(NodeList.prototype, "length"), itemOf = NodeList.prototype.item;
var qsaEl = ElP.querySelectorAll, qsaFrag = FragP.querySelectorAll, removeEl = ElP.remove, cloneNode = NodeP.cloneNode;
var innerHTMLDesc = getDesc(ElP, "innerHTML"), outerHTMLDesc = getDesc(ElP, "outerHTML");
var shadowInnerDesc = typeof ShadowRoot !== "undefined" ? getDesc(ShadowRoot.prototype, "innerHTML") : null;
var origReplaceChildren = ElP.replaceChildren, origFragReplaceChildren = FragP.replaceChildren, origBefore = ElP.before, origAfter = ElP.after, origPrepend = ElP.prepend, origAppend = ElP.append, origReplaceWith = ElP.replaceWith;
var createElement = DocP.createElement, DOMParserCtor = W.DOMParser, parseFromString = DOMParser.prototype.parseFromString;
var setAttribute = ElP.setAttribute;
function stamp(node, qsa) {
  if (!NONCE) return;
  if (qsa === qsaEl && apply(localNameOf, node, []) === "script") apply(setAttribute, node, ["nonce", NONCE]);
  var found = apply(qsa, node, ["script"]), n = apply(lengthOf, found, []);
  for (var i = 0; i < n; i++) apply(setAttribute, apply(itemOf, found, [i]), ["nonce", NONCE]);
}
var BAD = "link,meta,base";
var bad = function (el) { var n = apply(localNameOf, el, []); return n === "link" || n === "meta" || n === "base"; };

function list(nodes) { var out = [], n = apply(lengthOf, nodes, []); for (var i = 0; i < n; i++) out.push(apply(itemOf, nodes, [i])); return out; }
function scrub(node) {
  if (node === null || typeof node !== "object") return true;
  var t = apply(nodeTypeOf, node, []);
  if (t === 1) { if (bad(node)) return false; list(apply(qsaEl, node, [BAD])).forEach(function (x) { apply(removeEl, x, []); }); stamp(node, qsaEl); }
  else if (t === 11) { list(apply(qsaFrag, node, [BAD])).forEach(function (x) { apply(removeEl, x, []); }); stamp(node, qsaFrag); }
  return true;
}
function lock(proto, name, desc) { try { desc.configurable = false; if ("value" in desc) desc.writable = false; defineProperty(proto, name, desc); } catch (e) {} }
function guardFirst(proto, name) {
  var orig = proto[name]; if (typeof orig !== "function") return;
  lock(proto, name, { value: function (node) { if (!scrub(node)) return arguments.length > 1 && name === "replaceChild" ? arguments[1] : node; return apply(orig, this, arguments); }, enumerable: true });
}
function guardAll(proto, name) {
  var orig = proto[name]; if (typeof orig !== "function") return;
  lock(proto, name, { value: function () { var args = []; for (var i = 0; i < arguments.length; i++) if (scrub(arguments[i])) args.push(arguments[i]); return apply(orig, this, args); }, enumerable: true });
}
[NodeP].forEach(function (p) { ["appendChild", "insertBefore", "replaceChild"].forEach(function (m) { guardFirst(p, m); }); });
[ElP, DocP, FragP, CharacterData.prototype, DocumentType.prototype].forEach(function (p) {
  ["append", "prepend", "before", "after", "replaceWith", "replaceChildren"].forEach(function (m) { if (Object.prototype.hasOwnProperty.call(p, m)) guardAll(p, m); });
  if (Object.prototype.hasOwnProperty.call(p, "moveBefore")) guardFirst(p, "moveBefore");
});
guardFirst(Range.prototype, "insertNode");
guardFirst(Range.prototype, "surroundContents");
(function () { var orig = ElP.insertAdjacentElement; lock(ElP, "insertAdjacentElement", { value: function (where, el) { return scrub(el) ? apply(orig, this, [where, el]) : null; }, enumerable: true }); })();

function parsed(context, html) {
  var holder = apply(cloneNode, context, [false]);
  apply(innerHTMLDesc.set, holder, [String(html)]);
  scrub(holder);
  return list(apply(childNodesOf, holder, []));
}
function holderFor(node) {
  var t = apply(nodeTypeOf, node, []);
  return t === 1 ? node : apply(createElement, D, ["body"]);
}
lock(ElP, "innerHTML", { get: innerHTMLDesc.get, set: function (html) {
  if (apply(localNameOf, this, []) === "template") return apply(innerHTMLDesc.set, this, [html]);
  apply(origReplaceChildren, this, parsed(this, html));
}, enumerable: true });
if (shadowInnerDesc) lock(ShadowRoot.prototype, "innerHTML", { get: shadowInnerDesc.get, set: function (html) {
  apply(origFragReplaceChildren, this, parsed(this.host || apply(createElement, D, ["div"]), html));
}, enumerable: true });
lock(ElP, "outerHTML", { get: outerHTMLDesc.get, set: function (html) {
  var parent = apply(parentOf, this, []);
  if (!parent || apply(nodeTypeOf, parent, []) === 9) return apply(outerHTMLDesc.set, this, [html]);
  apply(origReplaceWith, this, parsed(holderFor(parent), html));
}, enumerable: true });
lock(ElP, "insertAdjacentHTML", { value: function (where, html) {
  var w = String(where).toLowerCase(), parent = apply(parentOf, this, []);
  if (w === "afterbegin") return void apply(origPrepend, this, parsed(this, html));
  if (w === "beforeend") return void apply(origAppend, this, parsed(this, html));
  if ((w === "beforebegin" || w === "afterend") && parent && apply(nodeTypeOf, parent, []) !== 9)
    return void apply(w === "beforebegin" ? origBefore : origAfter, this, parsed(holderFor(parent), html));
  throw new DOMException("insertAdjacentHTML: not here", "NoModificationAllowedError");
}, enumerable: true });
if (ElP.setHTMLUnsafe) lock(ElP, "setHTMLUnsafe", { value: function (html) { this.innerHTML = html; }, enumerable: true });
if (typeof ShadowRoot !== "undefined" && ShadowRoot.prototype.setHTMLUnsafe) lock(ShadowRoot.prototype, "setHTMLUnsafe", { value: function (html) { this.innerHTML = html; }, enumerable: true });
if (Document.parseHTMLUnsafe) lock(Document, "parseHTMLUnsafe", { value: function (html) { return apply(parseFromString, new DOMParserCtor(), [String(html), "text/html"]); }, enumerable: true });
lock(DocP, "write", { value: function () {}, enumerable: true });
lock(DocP, "writeln", { value: function () {}, enumerable: true });
(function () { var orig = DocP.execCommand; lock(DocP, "execCommand", { value: function (cmd) { return String(cmd).toLowerCase() === "inserthtml" ? false : apply(orig, this, arguments); }, enumerable: true }); })();
try { new MutationObserver(function (records) { records.forEach(function (r) { list(r.addedNodes).forEach(function (n) { if (apply(nodeTypeOf, n, []) === 1 && bad(n)) apply(removeEl, n, []); }); }); }).observe(D.documentElement, { childList: true, subtree: true }); } catch (e) {}

var post = function (msg) { try { PARENT.postMessage(msg, ORIGIN); } catch (e) {} };
W.addEventListener("submit", function (e) {
  if (e.defaultPrevented) return;
  var method = "";
  try { var by = e.submitter, form = e.target; method = String((by && by.getAttribute("formmethod")) || (form && form.getAttribute("method")) || "").toLowerCase(); } catch (err) {}
  if (method !== "dialog") e.preventDefault();
});
W.addEventListener("message", function (e) {
  if (e.source !== PARENT || e.origin !== ORIGIN) return;
  var d = e.data;
  if (!d) return;
  if (d.type === "library:still") { if (typeof d.n === "string" && d.n.length <= 64) post({ type: "library:here", n: d.n, k: KEY }); return; }
  if (d.type === "library:room") return roomSaid(d.room);
  if (d.type === "library:asked") return askedSaid(d);
  if (d.type !== "library:reader" || typeof d.fields !== "object" || d.fields === null) return;
  list(apply(DocP.querySelectorAll, D, ["[data-reader-field]"])).forEach(function (el) {
    var v = d.fields[el.getAttribute("data-reader-field")];
    if (typeof v === "string") el.textContent = v;
  });
}, true);
${ROOM_RUNTIME}
W.addEventListener("click", function (e) {
  var t = e.target, a = t && t.closest ? t.closest("a[href], area[href]") : null;
  if (roomClick(t)) { e.preventDefault(); return; }
  if (!a) return;
  var url; try { url = new URL(a.href); } catch (err) { e.preventDefault(); return; }
  if (url.protocol === "javascript:") return;
  var here = new URL(D.URL);
  if (url.hash && url.origin === here.origin && url.pathname === here.pathname && url.search === here.search) return;
  e.preventDefault();
  if (/^(https?|mailto|tel):$/.test(url.protocol) && url.origin !== here.origin) post({ type: "library:link", href: url.href });
}, true);

// The reader's own input inside the frame, which the page around it never sees: a page that fills the window takes
// every press, key, wheel and scroll, so a room's visit tracker would think nobody was reading. Only the browser's
// own events count (a script's are not a reader), and the page around it hears at most one a second.
var nowMs = Date.now, activeAt = 0;
var active = function (e) {
  if (!e.isTrusted) return;
  var t = apply(nowMs, Date, []);
  if (t - activeAt < 1000) return;
  activeAt = t;
  post({ type: "library:active" });
};
["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "scroll"].forEach(function (ev) { W.addEventListener(ev, active, { capture: true, passive: true }); });

function ready() {
  // The frame is as tall as its content (the page scrolls, not the frame), so a section's place is
  // fixed in the frame's document. An app's frame is the size of the screen and scrolls within itself. It reports each section's top and height; the parent, which knows
  // where the frame sits and how far the reader has scrolled, decides what is on screen (ArtifactFrame).
  if (WINDOWED) post({ type: "library:window" });
  // A section the page is not showing is left out, so a room counts the screen a reader is on and not the ones
  // behind it: one the browser says is not drawn or not visible (display none, hidden, visibility, no opacity;
  // an empty box, where the browser cannot say), and one wholly off to a side of the frame (a slide waiting
  // its turn). The list is sent only when it differs from the last one sent. It asks the browser through this
  // script's own copies of its functions, and nothing in it can throw past here: what follows it in ready()
  // (the room, the reader's fields) must not depend on a page's count of its own sections.
  var told = null;
  var sections = function () {
    try {
      var items = [], now = "", wide = W.innerWidth;
      list(apply(DocP.querySelectorAll, D, ["[data-section], [data-sec]"])).forEach(function (el) {
        var id = String(apply(attrOf, el, ["data-section"]) || apply(attrOf, el, ["data-sec"]) || apply(attrOf, el, ["id"]) || "").slice(0, 200);
        var r = apply(rectOf, el, []);
        var hidden = shownOf ? !apply(shownOf, el, [{ visibilityProperty: true, opacityProperty: true }]) : r.width === 0 && r.height === 0;
        // Slides stand at fractions of a pixel (a third of 300%): one with less than a pixel in the frame is off it.
        var aside = r.width > 0 && (r.right <= 1 || (wide > 0 && r.left >= wide - 1));
        if (!id || hidden || aside || items.length >= 500) return;
        var s = { id: id, top: Math.round(r.top + W.scrollY), height: Math.round(r.height) };
        items.push(s);
        now += id.length + ":" + id + s.top + "," + s.height + ";";
      });
      if (now === told) return;
      told = now;
      post({ type: "library:sections", items: items });
    } catch (e) {}
  };
  var report = function () {
    if (!WINDOWED) post({ type: "library:height", px: (${CONTENT_HEIGHT})(D, W) });
    sections();
  };
  try { var sizes = new ResizeObserver(report); sizes.observe(D.documentElement); if (D.body) sizes.observe(D.body); } catch (e) {}
  // An image that arrives late, or a part that opens without changing the document's own box.
  W.addEventListener("load", report);
  W.addEventListener("resize", report);
  if (D.fonts && D.fonts.ready && D.fonts.ready.then) D.fonts.ready.then(report);
  report();
  // An app swaps one screen for another without its document changing size, so none of the above fires. Its
  // sections are looked at again, four times a second at most by this way, when its address changes, when its
  // content does (what is in it; a class, a style, hidden, open, or a section's own name), when a box is
  // ticked, something opens or closes, or a fade or a move ends, and when something in it scrolls. A page
  // may clear every timer there is, this one too: one not heard from in a second is taken for lost and set again.
  var waiting = 0;
  var changed = function () {
    var t = apply(nowMs, Date, []);
    if (waiting && t - waiting < 1000) return;
    waiting = t;
    apply(later, W, [function () { waiting = 0; sections(); }, 250]);
  };
  ["hashchange", "change", "toggle", "transitionend", "animationend"].forEach(function (ev) { W.addEventListener(ev, changed, true); });
  try { new MutationObserver(changed).observe(D.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style", "hidden", "open", "id", "data-section", "data-sec"] }); } catch (e) {}
  // When the frame scrolls within itself (its content follows its height), the parent cannot read its
  // scroll across the origin boundary, so it is reported here. When the page scrolls, this never fires.
  var ticking = false;
  W.addEventListener("scroll", function () {
    changed();
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(function () { ticking = false; post({ type: "library:scroll", y: Math.round(W.scrollY) }); });
  }, true);
  post({ type: "library:ready" });
  roomTone();
}
if (D.readyState === "loading") D.addEventListener("DOMContentLoaded", ready); else ready();
})();`;
}
