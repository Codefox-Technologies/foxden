import sanitizeHtml from "sanitize-html";
import type { Id } from "../types";

/**
 * A small Markdown subset, rendered on the server and then passed through an allow-list sanitiser, so the
 * browser never sees raw HTML from a body.
 * Links: http(s), mailto and same-site paths only. Images: only files uploaded to this record
 * (`allowedFiles`); an external image becomes a plain link, an unknown file id its alt text.
 */
export interface RenderContext {
  /** Mentioned principal id → display name; an unknown id draws "@someone". */
  names: ReadonlyMap<Id, string>;
  /** Image files uploaded to the record the update belongs to. */
  allowedFiles: ReadonlySet<Id>;
  /** Links only to this origin, every other URL shown as text: an AI draft's words came from a model. */
  localLinksOnly?: boolean;
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const TASK_RE = /^(\s*[-*] \[)([ xX])(\] )/;
const FENCE_RE = /^\s*```/;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** http(s), mailto, or a same-site path (never `//host`, never javascript:). */
export function safeHref(raw: string): string | null {
  const u = raw.trim();
  if (/^\/(?!\/)[^\s\\]*$/.test(u)) return u;
  if (/^mailto:[^\s<>"]+@[^\s<>"]+$/i.test(u)) return u;
  try {
    const p = new URL(u);
    if ((p.protocol === "http:" || p.protocol === "https:") && /^https?:\/\//i.test(u)) return p.href;
  } catch { /* Not a URL */ }
  return null;
}

function inline(text: string, ctx: RenderContext): string {
  const linkOf = (u: string) => { const h = safeHref(u); return h && ctx.localLinksOnly && !h.startsWith("/") ? null : h; };
  const held: string[] = [];
  const hold = (html: string) => `\u0000${held.push(html) - 1}\u0000`;
  let s = text.replace(/\u0000/g, "");
  // Code spans first: nothing inside them is formatting.
  s = s.replace(/`([^`\n]+)`/g, (_, code: string) => hold(`<code>${esc(code)}</code>`));
  s = s.replace(new RegExp(`<@(${UUID})>`, "gi"), (_, id: string) => {
    const name = ctx.names.get(id.toLowerCase());
    return hold(`<span class="wl-mention" data-mention="${id.toLowerCase()}">@${esc(name ?? "someone")}</span>`);
  });
  s = s.replace(/!\[([^\]\n]{0,200})\]\(([^)\s]{1,500})\)/g, (_, alt: string, src: string) => {
    const file = new RegExp(`^file:(${UUID})$`, "i").exec(src)?.[1]?.toLowerCase();
    if (file && ctx.allowedFiles.has(file)) return hold(`<img src="/api/files/${file}" alt="${esc(alt)}">`);
    const href = linkOf(src);
    if (href) return hold(`<a href="${esc(href)}">${esc(alt || href)}</a>`);
    return hold(esc(alt || "image"));
  });
  s = s.replace(/\[([^\]\n]{1,500})\]\(([^)\s]{1,2000})\)/g, (whole, label: string, url: string) => {
    const href = linkOf(url);
    return href ? hold(`<a href="${esc(href)}">${esc(label)}</a>`) : whole;
  });
  s = s.replace(/\bhttps?:\/\/[^\s<>()"']+[^\s<>()"'.,;:!?]/g, (url) => {
    const href = linkOf(url);
    return href ? hold(`<a href="${esc(href)}">${esc(url)}</a>`) : url;
  });
  s = esc(s)
    .replace(/\*\*(?=\S)([^\n]*?\S)\*\*/g, "<strong>$1</strong>")
    .replace(/~~(?=\S)([^\n]*?\S)~~/g, "<s>$1</s>")
    .replace(/(^|[^\w*])\*(?=[^\s*])([^\n*]*?[^\s*])\*(?![\w*])/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_(?=[^\s_])([^\n_]*?[^\s_])_(?!\w)/g, "$1<em>$2</em>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => held[Number(i)]!);
}

type Block =
  | { k: "p"; lines: string[] }
  | { k: "quote"; lines: string[] }
  | { k: "ul" | "tasks"; items: string[]; done?: boolean[] }
  | { k: "ol"; items: string[]; start: number }
  | { k: "code"; lines: string[] };

function blocks(body: string): Block[] {
  const out: Block[] = [];
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const last = () => out[out.length - 1];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (FENCE_RE.test(line)) {
      const code: string[] = [];
      for (i++; i < lines.length && !FENCE_RE.test(lines[i]!); i++) code.push(lines[i]!);
      out.push({ k: "code", lines: code });
      continue;
    }
    if (!line.trim()) { out.push({ k: "p", lines: [] }); continue; }
    const task = TASK_RE.exec(line);
    if (task) {
      const b = last();
      const text = line.slice(task[0].length);
      if (b?.k === "tasks") { b.items.push(text); b.done!.push(task[2] !== " "); } else out.push({ k: "tasks", items: [text], done: [task[2] !== " "] });
      continue;
    }
    const bullet = /^\s*[-*] (.*)$/.exec(line);
    if (bullet) {
      const b = last();
      if (b?.k === "ul") b.items.push(bullet[1]!); else out.push({ k: "ul", items: [bullet[1]!] });
      continue;
    }
    const num = /^\s*(\d{1,6})[.)] (.*)$/.exec(line);
    if (num) {
      const b = last();
      if (b?.k === "ol") b.items.push(num[2]!); else out.push({ k: "ol", items: [num[2]!], start: Number(num[1]) });
      continue;
    }
    const quote = /^\s*> ?(.*)$/.exec(line);
    if (quote) {
      const b = last();
      if (b?.k === "quote") b.lines.push(quote[1]!); else out.push({ k: "quote", lines: [quote[1]!] });
      continue;
    }
    const b = last();
    if (b?.k === "p" && b.lines.length) b.lines.push(line); else out.push({ k: "p", lines: [line] });
  }
  return out.filter((b) => !(b.k === "p" && !b.lines.length));
}

export function renderUpdate(body: string, ctx: RenderContext): string {
  let task = 0;
  const html = blocks(body).map((b) => {
    switch (b.k) {
      case "p": return `<p>${b.lines.map((l) => inline(l, ctx)).join("<br>")}</p>`;
      case "quote": return `<blockquote>${b.lines.map((l) => inline(l, ctx)).join("<br>")}</blockquote>`;
      case "code": return `<pre><code>${esc(b.lines.join("\n"))}</code></pre>`;
      case "ul": return `<ul>${b.items.map((t) => `<li>${inline(t, ctx)}</li>`).join("")}</ul>`;
      case "ol": return `<ol${b.start !== 1 ? ` start="${b.start}"` : ""}>${b.items.map((t) => `<li>${inline(t, ctx)}</li>`).join("")}</ol>`;
      case "tasks": return `<ul class="sx-tasks">${b.items.map((t, j) =>
        `<li class="sx-task"><input type="checkbox" data-task="${task++}"${b.done![j] ? " checked" : ""}> ${inline(t, ctx)}</li>`).join("")}</ul>`;
    }
  }).join("");
  return sanitizeUpdateHtml(html);
}

const FILE_SRC = new RegExp(`^/api/files/${UUID}$`, "i");

/** Every rendered update passes this, whatever produced it. */
export function sanitizeUpdateHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: ["p", "br", "strong", "em", "s", "code", "pre", "a", "ul", "ol", "li", "blockquote", "span", "img", "input"],
    allowedAttributes: {
      a: ["href", "rel", "target"], span: ["class", "data-mention"], img: ["src", "alt"],
      input: ["type", "checked", "data-task"], ol: ["start"], ul: ["class"], li: ["class"],
    },
    allowedClasses: { span: ["wl-mention"], ul: ["sx-tasks"], li: ["sx-task"] },
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesByTag: { img: [] },
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    transformTags: {
      a: (tagName, attribs) => ({
        tagName,
        attribs: { ...attribs, rel: "noopener noreferrer", ...(attribs.href?.startsWith("/") ? {} : { target: "_blank" }) },
      }),
      input: (tagName, attribs) => ({ tagName, attribs: { ...attribs, type: "checkbox" } }),
    },
    exclusiveFilter: (frame) =>
      (frame.tag === "img" && !FILE_SRC.test(frame.attribs.src ?? ""))
      || (frame.tag === "a" && !frame.attribs.href),
  });
}

/** To check they belong to the record. */
export function embeddedFiles(body: string): Id[] {
  return [...body.matchAll(new RegExp(`!\\[[^\\]\\n]*\\]\\(file:(${UUID})\\)`, "gi"))].map((m) => m[1]!.toLowerCase());
}

export function countTasks(body: string): number {
  return taskLines(body.split("\n")).length;
}

function taskLines(lines: string[]): number[] {
  const out: number[] = [];
  let fenced = false;
  lines.forEach((l, i) => {
    if (FENCE_RE.test(l)) fenced = !fenced;
    else if (!fenced && TASK_RE.test(l.replace(/\r$/, ""))) out.push(i);
  });
  return out;
}

/** `index` is 0-based, in document order; null when there is no such item. */
export function setTask(body: string, index: number, done: boolean): string | null {
  const lines = body.split("\n");
  const at = taskLines(lines)[index];
  if (at === undefined) return null;
  lines[at] = lines[at]!.replace(TASK_RE, (_, a: string, _x: string, b: string) => `${a}${done ? "x" : " "}${b}`);
  return lines.join("\n");
}
