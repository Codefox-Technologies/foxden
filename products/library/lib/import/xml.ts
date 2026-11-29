/**
 * A small XML reader for Confluence's XML export (`entities.xml`, design §18 phase 5): the file is
 * machine-written Hibernate records, so this reads just what it holds (elements, attributes, text,
 * CDATA, comments, the five named entities and numeric references) and never fetches, includes or
 * expands anything else. A DOCTYPE and processing instructions are skipped, never read.
 *
 * `readRecords` turns `<object class="Page">…</object>` into a record: its id, each `<property>` (a text
 * value, or a reference to another object by its id) and each `<collection>` of references.
 */

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: Array<XmlElement | string>;
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Text with the five named entities and numeric references read; anything else stays as written. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, ref: string) => {
    if (ref[0] === "#") {
      const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[ref] ?? whole;
  });
}

const ATTR = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** The document's root element. Throws on markup that is not closed as it was opened. */
export function parseXml(xml: string): XmlElement {
  const root: XmlElement = { name: "#document", attrs: {}, children: [] };
  const stack: XmlElement[] = [root];
  let i = 0;
  const text = (s: string) => {
    if (!s) return;
    const top = stack.at(-1)!;
    const last = top.children.at(-1);
    if (typeof last === "string") top.children[top.children.length - 1] = last + s;
    else top.children.push(s);
  };
  while (i < xml.length) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) {
      text(decodeEntities(xml.slice(i)));
      break;
    }
    if (lt > i) text(decodeEntities(xml.slice(i, lt)));
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (end < 0) throw new Error("An unclosed CDATA section.");
      text(xml.slice(lt + 9, end));
      i = end + 3;
    } else if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end < 0) throw new Error("An unclosed comment.");
      i = end + 3;
    } else if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);
      if (end < 0) throw new Error("An unclosed processing instruction.");
      i = end + 2;
    } else if (xml.startsWith("<!", lt)) {
      // A DOCTYPE (with an internal subset, perhaps): skipped, never read.
      let depth = 0;
      let j = lt + 2;
      for (; j < xml.length; j++) {
        if (xml[j] === "[") depth++;
        else if (xml[j] === "]") depth--;
        else if (xml[j] === ">" && depth <= 0) break;
      }
      i = j + 1;
    } else if (xml[lt + 1] === "/") {
      const end = xml.indexOf(">", lt);
      if (end < 0) throw new Error("An unclosed end tag.");
      const name = xml.slice(lt + 2, end).trim();
      const top = stack.pop();
      if (!top || top.name !== name || !stack.length) throw new Error(`An end tag </${name}> that closes nothing open.`);
      i = end + 1;
    } else {
      // A start tag: its end is the first `>` outside a quoted value.
      let j = lt + 1;
      let quote: string | null = null;
      for (; j < xml.length; j++) {
        const c = xml[j]!;
        if (quote) {
          if (c === quote) quote = null;
        } else if (c === '"' || c === "'") quote = c;
        else if (c === ">") break;
      }
      if (j >= xml.length) throw new Error("An unclosed start tag.");
      const raw = xml.slice(lt + 1, j);
      const selfClosing = raw.endsWith("/");
      const body = selfClosing ? raw.slice(0, -1) : raw;
      const name = /^[^\s/>]+/.exec(body)?.[0];
      if (!name) throw new Error("A tag with no name.");
      const attrs: Record<string, string> = {};
      for (const m of body.slice(name.length).matchAll(ATTR)) attrs[m[1]!] = decodeEntities(m[2] ?? m[3] ?? "");
      const el: XmlElement = { name, attrs, children: [] };
      stack.at(-1)!.children.push(el);
      if (!selfClosing) stack.push(el);
      i = j + 1;
    }
  }
  if (stack.length !== 1) throw new Error(`<${stack.at(-1)!.name}> is never closed.`);
  return root;
}

/** An element's text: its own and its children's, in order. */
export function textOf(el: XmlElement): string {
  return el.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");
}

const elements = (el: XmlElement) => el.children.filter((c): c is XmlElement => typeof c !== "string");

/** A reference to another record: its class and its id. */
export interface RecordRef {
  class: string;
  id: string;
}

/** One `<object>` of an export: its class, id, properties and collections. */
export interface XmlRecord {
  class: string;
  id: string;
  /** A property's text, or null when it is empty or a reference. */
  text(name: string): string | null;
  /** A property that refers to another record. */
  ref(name: string): RecordRef | null;
  /** A collection's references, in order. */
  list(name: string): RecordRef[];
}

function refOf(el: XmlElement): RecordRef | null {
  const id = elements(el).find((c) => c.name === "id");
  return id ? { class: el.attrs.class ?? "", id: textOf(id).trim() } : null;
}

/** Every `<object>` under the root (`<hibernate-generic>`), as records. */
export function readRecords(xml: string): XmlRecord[] {
  const doc = parseXml(xml);
  const top = elements(doc).find((e) => e.name === "hibernate-generic") ?? doc;
  const out: XmlRecord[] = [];
  for (const obj of elements(top)) {
    if (obj.name !== "object") continue;
    const kids = elements(obj);
    const id = kids.find((c) => c.name === "id");
    const props = new Map<string, XmlElement>();
    const lists = new Map<string, RecordRef[]>();
    for (const c of kids) {
      if (c.name === "property" && c.attrs.name) props.set(c.attrs.name, c);
      else if (c.name === "collection" && c.attrs.name) lists.set(c.attrs.name, elements(c).flatMap((e) => (e.name === "element" ? [refOf(e)].filter((r): r is RecordRef => !!r) : [])));
    }
    out.push({
      class: obj.attrs.class ?? "",
      id: id ? textOf(id).trim() : "",
      text: (name) => {
        const p = props.get(name);
        if (!p || elements(p).some((c) => c.name === "id")) return null;
        const t = textOf(p);
        return t === "" ? null : t;
      },
      ref: (name) => {
        const p = props.get(name);
        return p ? refOf(p) : null;
      },
      list: (name) => lists.get(name) ?? [],
    });
  }
  return out;
}
