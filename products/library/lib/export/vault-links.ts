/**
 * A doc's links, read and rewritten for a vault (build-phase §10 item 6): every link Library's grammar
 * knows (`[[Page]]`, `[[space-slug:Page#Heading|shown]]`, a markdown link to a page's URL, a mirrored
 * file's link by path, and each of those as a frontmatter property's value) is found here, and the
 * caller decides what each becomes in Obsidian's grammar:
 *
 * - `{ wiki }`: a `[[vault/path#Heading|shown]]` link to a note or file in the vault;
 * - `{ href }`: a markdown link to an address (a page the reader can open in Library that is not in
 *   the vault);
 * - `{ text }`: the words as the doc shows them, and no link at all (a page the reader cannot open,
 *   one in the trash, or one that does not exist: the three read the same, so the vault never says
 *   which).
 *
 * An image a doc holds (`/api/pages/<id>/images/<hash>`) is never in a vault (§16.4: Library reads no
 * text from an image, so it cannot have scanned it), so it becomes a link to the image in Library.
 *
 * Pure: it knows no page. Everything else in the doc is as it was written (the codec writes an
 * unchanged block back byte for byte), and a doc whose links all stay as they are is returned as is.
 */
import type { Mark, Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import { docToMarkdown, markdownToDoc } from "@/lib/doc/codec";
import { filePath, parseTarget } from "@/lib/links/parse";

export type VaultLink =
  | { kind: "title"; space: string | null; title: string; anchor: string | null }
  | { kind: "url"; pageId: string; anchor: string | null }
  | { kind: "path"; path: string; anchor: string | null };

export type VaultLinkAnswer = { wiki: string; anchor: string | null } | { href: string } | { text: true };

/** What a link becomes: given the link and the words it shows. */
export type Decide = (link: VaultLink, shown: string) => VaultLinkAnswer;

const PAGE_URL = /^(?:https?:\/\/[^/?#]+)?\/p\/(pge_[0-9A-Za-z]{16})(?:([/?#].*))?$/;
const IMAGE_URL = /^(?:https?:\/\/[^/?#]+)?(\/api\/pages\/pge_[0-9A-Za-z]{16}\/images\/[0-9a-f]{64})$/;
const WIKI = /\[\[([^[\]\n]+?)\]\]/g;
const MD_LINK = /\[([^\]\n]*)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/g;

const anchorOf = (rest: string | undefined): string | null => {
  const hash = rest?.indexOf("#") ?? -1;
  if (!rest || hash < 0) return null;
  try {
    return decodeURIComponent(rest.slice(hash + 1)) || null;
  } catch {
    return rest.slice(hash + 1) || null;
  }
};

/** A markdown link's href as a link Library reads, or null for any other address. */
function hrefLink(href: string): VaultLink | null {
  const url = PAGE_URL.exec(href);
  if (url) return { kind: "url", pageId: url[1]!, anchor: anchorOf(url[2]) };
  const f = filePath(href);
  return f ? { kind: "path", path: f.path, anchor: f.anchor } : null;
}

/** `[[target]]`'s inside, as a link; null for `[[#Heading]]`, a place in the same page. */
function titleLink(raw: string): VaultLink | null {
  const t = parseTarget(raw);
  return t.title ? { kind: "title", space: t.space, title: t.title, anchor: t.anchor } : null;
}

/** `[[wiki#anchor|shown]]`, without `|shown` when it would show the same words. */
const wikiText = (a: { wiki: string; anchor: string | null }, shown: string): string => {
  const target = `${a.wiki}${a.anchor ? `#${a.anchor}` : ""}`;
  return shown === target ? `[[${target}]]` : `[[${target}|${shown}]]`;
};

/** The frontmatter block's source with each link answered for; the delimiters and everything else as written. */
function rewriteFrontmatter(source: string, decide: Decide): string {
  return source
    .split("\n")
    .map((line) => {
      if (/^(---|\.\.\.)\s*$/.test(line)) return line;
      let changed = line.replace(WIKI, (whole, inner: string) => {
        const bar = inner.search(/\\?\|/);
        const raw = bar < 0 ? inner : inner.slice(0, bar);
        const shown = bar < 0 ? raw.trim() : inner.slice(inner.indexOf("|", bar) + 1).trim();
        const link = titleLink(raw);
        if (!link) return whole;
        const a = decide(link, shown);
        return "wiki" in a ? wikiText(a, shown) : "href" in a ? `[${shown}](${a.href})` : shown;
      });
      changed = changed.replace(MD_LINK, (whole, text: string, href: string) => {
        const link = hrefLink(href);
        if (!link) return whole;
        const a = decide(link, text);
        return "wiki" in a ? wikiText(a, text) : "href" in a ? `[${text}](${a.href})` : text;
      });
      // A page's URL standing alone as a property's value: a link too. Obsidian reads a link in a property only quoted.
      const bare = /^(\s*[A-Za-z0-9_][\w .-]*?\s*:\s+|\s+-\s+)(["']?)(\S+?)\2\s*$/.exec(changed);
      if (bare && PAGE_URL.test(bare[3]!)) {
        const link = hrefLink(bare[3]!)!;
        const a = decide(link, bare[3]!);
        if ("wiki" in a) changed = `${bare[1]}"${wikiText(a, `${a.wiki}${a.anchor ? `#${a.anchor}` : ""}`)}"`;
        else if ("href" in a) changed = `${bare[1]}${bare[2]}${a.href}${bare[2]}`;
      }
      return changed;
    })
    .join("\n");
}

function commonMarks(doc: Node, from: number, to: number): readonly Mark[] {
  let common: readonly Mark[] | null = null;
  doc.nodesBetween(from, to, (n) => {
    if (!n.isInline) return true;
    const own = n.marks.filter((m) => m.type.name !== "link");
    common = common === null ? own : common.filter((m) => m.isInSet(own));
    return false;
  });
  return common ?? [];
}

type Edit =
  | { at: number; kind: "pageLink"; node: Node }
  | { at: number; to: number; kind: "run"; href: string; text: string }
  | { at: number; kind: "image"; node: Node; src: string };

/** `source` (a frontmatter block, its delimiters included) with each property added that it does not already name. */
function withProperties(source: string, properties: ReadonlyArray<[key: string, yaml: string]>): string {
  const lines = source.split("\n");
  const close = lines.findLastIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l));
  const at = close < 0 ? lines.length : close;
  const named = new Set(lines.slice(1, at).map((l) => /^([A-Za-z0-9_][\w .-]*?)\s*:/.exec(l)?.[1]).filter(Boolean));
  const added = properties.filter(([k]) => !named.has(k)).map(([k, v]) => `${k}: ${v}`);
  return [...lines.slice(0, at), ...added, ...lines.slice(at)].join("\n");
}

/**
 * `markdown` as a vault holds it: each link answered by `decide`, each of a doc's own images a link to
 * it in Library (`imageHref` makes the address), and `properties` (each a key and its value written as
 * YAML) added to its frontmatter where the doc does not set them itself, in a frontmatter block of its
 * own when it has none. Unchanged when there is nothing to do.
 */
export function rewriteForVault(markdown: string, decide: Decide, imageHref: (path: string) => string, properties: ReadonlyArray<[key: string, yaml: string]> = []): string {
  const doc = markdownToDoc(markdown);
  const { schema } = doc.type;
  const edits: Edit[] = [];
  let frontmatter = null as string | null;
  doc.descendants((node, pos) => {
    if (node.type.name === "frontmatter") {
      frontmatter = node.attrs.source as string;
      return false;
    }
    if (!node.inlineContent) return true;
    let run: Extract<Edit, { kind: "run" }> | null = null;
    node.forEach((child, offset) => {
      const at = pos + 1 + offset;
      const href = child.isText ? (child.marks.find((m) => m.type.name === "link")?.attrs.href as string | undefined) : undefined;
      if (run && href === run.href) {
        run.to = at + child.nodeSize;
        run.text += child.text!;
        return;
      }
      run = null;
      if (child.type.name === "pageLink") edits.push({ at, kind: "pageLink", node: child });
      else if (child.type.name === "image" && IMAGE_URL.test((child.attrs.src as string) ?? "")) edits.push({ at, kind: "image", node: child, src: child.attrs.src as string });
      else if (href && hrefLink(href)) edits.push((run = { at, to: at + child.nodeSize, kind: "run", href, text: child.text! }));
    });
    return false;
  });

  const tr = new Transform(doc);
  const link = schema.marks.link!;
  // Last first, so every edit's positions are still the doc's.
  for (const e of edits.sort((a, b) => b.at - a.at)) {
    if (e.kind === "pageLink") {
      const raw = e.node.attrs.target as string;
      const shown = (e.node.attrs.label as string | null) ?? raw;
      const l = titleLink(raw);
      if (!l) continue;
      const a = decide(l, shown);
      if ("wiki" in a) {
        const target = `${a.wiki}${a.anchor ? `#${a.anchor}` : ""}`;
        tr.setNodeMarkup(e.at, undefined, { ...e.node.attrs, target, label: shown === target ? null : shown });
      } else tr.replaceWith(e.at, e.at + e.node.nodeSize, schema.text(shown, "href" in a ? [...e.node.marks, link.create({ href: a.href })] : e.node.marks));
    } else if (e.kind === "run") {
      const a = decide(hrefLink(e.href)!, e.text);
      if ("wiki" in a) {
        const target = `${a.wiki}${a.anchor ? `#${a.anchor}` : ""}`;
        tr.replaceWith(e.at, e.to, schema.nodes.pageLink!.create({ target, label: e.text === target ? null : e.text }, null, commonMarks(tr.doc, e.at, e.to)));
      } else {
        tr.removeMark(e.at, e.to, link);
        if ("href" in a) tr.addMark(e.at, e.to, link.create({ href: a.href }));
      }
    } else {
      const path = IMAGE_URL.exec(e.src)![1]!;
      const alt = ((e.node.attrs.alt as string | null) ?? "").trim() || "Image";
      tr.replaceWith(e.at, e.at + e.node.nodeSize, schema.text(alt, [...e.node.marks, link.create({ href: imageHref(path) })]));
    }
  }
  if (frontmatter !== null) {
    const next = withProperties(rewriteFrontmatter(frontmatter, decide), properties);
    if (next !== frontmatter) tr.setNodeMarkup(0, undefined, { ...tr.doc.firstChild!.attrs, source: next });
  } else if (properties.length) {
    tr.insert(0, schema.nodes.frontmatter!.create({ source: withProperties("---\n---", properties) }));
  }
  return tr.docChanged ? docToMarkdown(tr.doc) : markdown;
}

/** Every link in `markdown` that `rewriteForVault` would ask about, in no particular order: what to resolve first. */
export function vaultLinksOf(markdown: string): VaultLink[] {
  const found: VaultLink[] = [];
  rewriteForVault(markdown, (l) => {
    found.push(l);
    return { text: true };
  }, (p) => p);
  return found;
}
