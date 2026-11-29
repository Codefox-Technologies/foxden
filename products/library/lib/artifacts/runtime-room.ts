/**
 * A room's elements, as the frame's runtime runs them (./runtime.ts puts this source inside its own closure;
 * lib/rooms/elements.ts). A page that is a room places the room's working parts
 * in its own design: `[data-room-items]` is filled with the room's list, `[data-room-item]` is a link to that item,
 * `[data-room-ask]` is the question box, `[data-room-name]`, `[data-room-sender]` and `[data-room-note]` are the room's
 * name, who sent it and their welcome message, and a scripted page reads the same facts from `window.room`.
 *
 * It draws with what the page around it said (`library:room`: what the standard list would show this reader, no
 * more), as text and never as markup, and it tells that page only two things: the name of an item to open, and
 * words the reader wrote. Neither is acted on here. The page around it looks the item up in the server's own list,
 * and asks the reader before a question is sent (components/artifacts/ArtifactFrame.tsx).
 *
 * Unstyled, each part is drawn by rules of no specificity (`:where`) that take the page's own font and colour, so
 * any rule the author writes wins. Uses the runtime's `W`, `D`, `post`, `list`, `apply` and captured DOM methods.
 */
export const ROOM_RUNTIME = String.raw`
var ROOM = null, asking = null;
var str = function (v, max) { return typeof v === "string" ? v.slice(0, max || 400) : ""; };
var make = function (tag, cls, text) { var el = apply(createElement, D, [tag]); if (cls) el.className = cls; if (text) el.textContent = text; return el; };
var kids = function (el) { return Array.prototype.slice.call(el.children); };
var all = function (root, sel) { return list(apply(root === D ? DocP.querySelectorAll : qsaEl, root, [sel])); };
var ROOM_CSS = ":where([data-room-items]){display:grid;gap:.6rem;margin:0;padding:0;list-style:none}" +
  ":where(.room-section){display:grid;gap:.6rem}:where(.room-section-title){margin:.6rem 0 0;font-size:.8em;font-weight:600;letter-spacing:.06em;text-transform:uppercase;opacity:.7}" +
  ":where(.room-item){display:grid;gap:.2rem;padding:.9rem 1.1rem;border:1px solid color-mix(in srgb,currentColor 20%,transparent);border-radius:.7rem;color:inherit;text-decoration:none;text-align:left;transition:border-color .15s,background-color .15s}" +
  ":where(.room-item:hover,.room-item:focus-visible){border-color:currentColor;background:color-mix(in srgb,currentColor 5%,transparent)}" +
  ":where(.room-item-title){display:block;font-weight:600}:where(.room-item-about){display:block;font-size:.9em;opacity:.8}" +
  ":where(.room-item-meta){display:flex;flex-wrap:wrap;gap:.25rem .75rem;font-size:.8em;opacity:.7}:where(.room-item-meta:empty){display:none}" +
  ":where(.room-item-badge){justify-self:start;padding:.05rem .5rem;border:1px solid currentColor;border-radius:99px;font-size:.72em;font-weight:600}" +
  ":where([data-room-item]){cursor:pointer}:where([data-room-item][data-shut]){opacity:.75}" +
  ":where([data-room-ask]){display:grid;gap:.6rem}:where(.room-ask-label){font-weight:600}" +
  ":where(.room-ask-input){box-sizing:border-box;width:100%;min-height:5.5em;padding:.7rem .85rem;border:1px solid color-mix(in srgb,currentColor 30%,transparent);border-radius:.6rem;background:transparent;color:inherit;font:inherit;resize:vertical}" +
  ":where(.room-ask-send){justify-self:start;padding:.6rem 1.3rem;border:1px solid currentColor;border-radius:.6rem;background:transparent;color:inherit;font:inherit;font-weight:600;cursor:pointer}" +
  ":where(.room-ask-send:disabled,.room-ask-input:disabled){opacity:.55;cursor:default}:where(.room-ask-status){margin:0;font-size:.9em}:where(.room-ask-status:empty){display:none}" +
  ":where(.room-sender-name){display:block;font-weight:600}:where(.room-sender-org){display:block;font-size:.9em;opacity:.75}" +
  ":where(.room-note-line){margin:0 0 .7em;white-space:pre-line}:where(.room-note-line:last-child){margin-bottom:0}" +
  ":where([data-room-sender][hidden],[data-room-note][hidden]){display:none}";
function roomStyles() {
  if (apply(DocP.querySelector, D, ["style[data-room-defaults]"])) return;
  var st = make("style"); st.setAttribute("data-room-defaults", ""); st.textContent = ROOM_CSS;
  var head = D.head || D.documentElement; head.insertBefore(st, head.firstChild);
}
function mark(el, item) {
  el.setAttribute("data-room-item", item.key);
  if (item.kind) el.setAttribute("data-kind", item.kind);
  if (item.shut) el.setAttribute("data-shut", "");
  if (item.change) el.setAttribute("data-change", item.change);
}
function slot(el, item) {
  var words = { title: item.title, about: item.about, kind: item.kindWord, change: item.change, opens: item.opens };
  var fill = function (x) { var v = words[x.getAttribute("data-room-text")]; if (v) x.textContent = v; else apply(removeEl, x, []); };
  all(el, "[data-room-text]").forEach(fill);
  if (el.hasAttribute("data-room-text")) fill(el);
}
function row(item, tpl) {
  if (tpl) {
    var copy = D.importNode(tpl.content, true), first = copy.firstElementChild;
    if (first) { mark(first, item); slot(first, item); return first; }
  }
  var a = make("a", "room-item"); a.setAttribute("href", "#"); mark(a, item);
  a.appendChild(make("span", "room-item-title", item.title));
  if (item.change) a.appendChild(make("span", "room-item-badge", item.change));
  if (item.about) a.appendChild(make("span", "room-item-about", item.about));
  var meta = make("span", "room-item-meta");
  if (item.kindWord) meta.appendChild(make("span", "room-item-kind", item.kindWord));
  if (item.opens) meta.appendChild(make("span", "room-item-opens", item.opens));
  a.appendChild(meta);
  return a;
}
function fillItems() {
  all(D, "[data-room-items]").forEach(function (box) {
    var tpl = null; kids(box).forEach(function (c) { if (!tpl && c.tagName === "TEMPLATE") tpl = c; });
    var only = (box.getAttribute("data-room-section") || "").trim().toLowerCase();
    var items = ROOM.items.filter(function (i) { return !only || (i.section || "").toLowerCase() === only; });
    kids(box).forEach(function (c) { if (c !== tpl) apply(removeEl, c, []); });
    var inList = /^(UL|OL)$/.test(box.tagName), put = function (into, el) { if (inList && !tpl) { var li = make("li"); li.appendChild(el); el = li; } into.appendChild(el); };
    var headed = !only && !tpl && !inList && items.some(function (i) { return i.section; }), groups = {};
    items.forEach(function (i) {
      if (!headed) return put(box, row(i, tpl));
      var name = i.section || "", g = groups[" " + name];
      if (!g) { g = groups[" " + name] = make("div", "room-section"); if (name) g.appendChild(make("h3", "room-section-title", name)); box.appendChild(g); }
      g.appendChild(row(i, tpl));
    });
    box.setAttribute("data-room-count", String(items.length));
  });
}
function askParts(box) {
  var input = all(box, "textarea")[0];
  if (!input) {
    var to = ROOM.ask.to, label = make("label", "room-ask-label", to ? "Ask " + to + " a question" : "Ask a question");
    input = make("textarea", "room-ask-input"); input.setAttribute("rows", "3");
    input.setAttribute("placeholder", to ? "Write to " + to + "…" : "Write your question…");
    input.setAttribute("aria-label", label.textContent);
    var button = make("button", "room-ask-send", "Ask"); button.setAttribute("type", "button");
    box.appendChild(label); box.appendChild(input); box.appendChild(button);
  }
  input.setAttribute("maxlength", "2000");
  var send = all(box, "[data-room-ask-send]")[0] || all(box, "button")[0] || null;
  var status = all(box, "[data-room-ask-status], .room-ask-status")[0];
  if (!status) { status = make("p", "room-ask-status"); box.appendChild(status); }
  status.setAttribute("role", "status");
  return { input: input, send: send, status: status };
}
function fillAsk() {
  all(D, "[data-room-ask]").forEach(function (box) {
    var p = askParts(box);
    if (!ROOM.ask.on) { p.input.disabled = true; if (p.send) p.send.disabled = true; p.status.textContent = ROOM.ask.note || ""; }
  });
}
function fillParts() {
  // The room's name, who sent it and their welcome message: text the page around it gave, never markup.
  all(D, "[data-room-name]").forEach(function (el) { el.textContent = ROOM.name; });
  all(D, "[data-room-sender]").forEach(function (box) {
    if (!ROOM.sender) return box.setAttribute("hidden", "");
    var words = { name: ROOM.sender.name, organisation: ROOM.sender.organisation }, own = all(box, "[data-room-text]");
    if (own.length) return own.forEach(function (x) { var v = words[x.getAttribute("data-room-text")]; if (v) x.textContent = v; else apply(removeEl, x, []); });
    kids(box).forEach(function (c) { apply(removeEl, c, []); });
    box.appendChild(make("span", "room-sender-name", ROOM.sender.name));
    if (ROOM.sender.organisation) box.appendChild(make("span", "room-sender-org", ROOM.sender.organisation));
  });
  all(D, "[data-room-note]").forEach(function (box) {
    if (!ROOM.note) return box.setAttribute("hidden", "");
    kids(box).forEach(function (c) { apply(removeEl, c, []); });
    box.textContent = "";
    ROOM.note.split(/\n\s*\n/).forEach(function (para) { if (para.trim()) box.appendChild(make("p", "room-note-line", para.trim())); });
  });
}
function openItem(ref) { var name = str(String(ref == null ? "" : ref), 200).trim(); if (ROOM && name) post({ type: "library:open", item: name }); }
function sendAsk(words, parts) {
  var body = str(String(words == null ? "" : words), 2000).trim();
  if (!ROOM || !ROOM.ask.on || asking) return;
  if (!body) { if (parts) parts.input.focus(); return; }
  asking = parts || {};
  if (parts) { parts.status.textContent = "Check it and send it in the box that has opened."; if (parts.send) parts.send.disabled = true; }
  post({ type: "library:ask", body: body });
}
function roomSaid(r) {
  if (!r || typeof r !== "object" || !Array.isArray(r.items) || !r.ask || typeof r.ask !== "object") return;
  var by = r.sender && typeof r.sender === "object" ? { name: str(r.sender.name, 120), organisation: str(r.sender.organisation, 160) } : null;
  ROOM = { name: str(r.name), sender: by && by.name ? by : null, note: str(r.note, 2000) || null, ask: { on: r.ask.on === true, to: str(r.ask.to, 80) || null, note: str(r.ask.note) || null }, items: r.items.slice(0, 500).map(function (i) {
    i = i && typeof i === "object" ? i : {};
    return { key: str(i.key, 200), title: str(i.title), kind: str(i.kind, 40) || null, kindWord: str(i.kindWord, 40) || null, about: str(i.about, 600) || null, change: str(i.change, 40) || null, shut: i.shut === true, opens: str(i.opens, 200) || null, section: str(i.section, 120) || null };
  }).filter(function (i) { return i.key && i.title; }) };
  roomStyles(); fillItems(); fillAsk(); fillParts();
  all(D, "[data-room-item]").forEach(function (el) { if (!/^(A|BUTTON)$/.test(el.tagName) && !el.hasAttribute("tabindex")) { el.setAttribute("tabindex", "0"); if (!el.hasAttribute("role")) el.setAttribute("role", "link"); } });
  // A scripted page draws from the same facts: window.room, and a "room" event on the document when they arrive.
  var api = { name: ROOM.name, sender: ROOM.sender ? Object.freeze({ name: ROOM.sender.name, organisation: ROOM.sender.organisation }) : null, note: ROOM.note, items: Object.freeze(ROOM.items.map(function (i) { return Object.freeze({ key: i.key, title: i.title, kind: i.kind, kindWord: i.kindWord, about: i.about, change: i.change, shut: i.shut, opens: i.opens, section: i.section }); })), ask: Object.freeze({ on: ROOM.ask.on, to: ROOM.ask.to }),
    open: function (ref) { openItem(ref); }, send: function (words) { sendAsk(words, null); } };
  try { defineProperty(W, "room", { value: Object.freeze(api), writable: false, configurable: true }); } catch (e) {}
  try { D.dispatchEvent(new CustomEvent("room", { detail: W.room })); } catch (e) {}
}
function askedSaid(d) {
  var p = asking; asking = null;
  if (!p || !p.input) return;
  if (p.send) p.send.disabled = false;
  if (d.ok === true) p.input.value = "";
  p.status.textContent = str(d.note);
}
/** A press inside the page: true when it was one of the room's elements, and the page around it has been told. */
function roomClick(t) {
  if (!ROOM || !t || !t.closest) return false;
  var box = t.closest("[data-room-ask]");
  if (box) {
    var p = askParts(box);
    if (p.send && (t === p.send || p.send.contains(t))) { sendAsk(p.input.value, p); return true; }
    return false;
  }
  var item = t.closest("[data-room-item]");
  if (item) { openItem(item.getAttribute("data-room-item")); return true; }
  return false;
}
W.addEventListener("keydown", function (e) {
  var t = e.target;
  if (!ROOM || !t || !t.closest) return;
  var box = t.closest("[data-room-ask]");
  if (box) { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && t.tagName === "TEXTAREA") { e.preventDefault(); sendAsk(t.value, askParts(box)); } return; }
  if (e.key !== "Enter" || /^(A|BUTTON|TEXTAREA|INPUT|SELECT)$/.test(t.tagName)) return;
  var item = t.closest("[data-room-item]");
  if (item) { e.preventDefault(); openItem(item.getAttribute("data-room-item")); }
}, true);
W.addEventListener("submit", function (e) { if (e.target && e.target.closest && e.target.closest("[data-room-ask]")) e.preventDefault(); }, true);
function roomTone() {
  // The colour the page ends on, where it is a plain opaque one (its last part's where that spans the page, else its own ground): the room's
  // own strip stands under it and takes its tone from it, so the strip reads as the page's last line.
  try {
    var last = D.body ? D.body.lastElementChild : null;
    while (last && /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(last.tagName)) last = last.previousElementSibling;
    if (last && D.body && last.getBoundingClientRect().width < D.body.getBoundingClientRect().width * 0.9) last = null;
    var from = [last, D.body, D.documentElement];
    for (var n = 0; n < from.length; n++) {
      var ground = from[n] ? W.getComputedStyle(from[n]).backgroundColor : "";
      if (/^rgb\(\d+, \d+, \d+\)$/.test(ground)) return post({ type: "library:tone", ground: ground });
    }
  } catch (e) {}
}
`;
