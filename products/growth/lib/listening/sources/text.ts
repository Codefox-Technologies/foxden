/** Words are kept and drawn as text, never as HTML. Pure. */

const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  hellip: "…",
  mdash: "-",
  ndash: "-",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  copy: "©",
  reg: "®",
  trade: "™",
};

/** Bounded, so a long run costs nothing. */
export function decodeEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]{1,10});/g, (whole, ref: string) => {
    if (ref[0] === "#") {
      const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[ref.toLowerCase()] ?? whole;
  });
}

const BREAKS = new Set(["br", "p", "/p", "/div", "/li", "/blockquote", "/pre", "/h1", "/h2", "/h3", "/h4", "/h5", "/h6"]);

/**
 * http and https addresses only. A scan with `indexOf`, never a backtracking pattern over the whole fragment: a tag
 * left open ends the text there, and a script or a style left open is dropped with everything after it.
 */
export function textOfHtml(html: string | null | undefined): { text: string; links: string[] } {
  if (!html) return { text: "", links: [] };
  const lower = html.toLowerCase();
  const links: string[] = [];
  let out = "";
  let pos = 0;
  while (pos < html.length) {
    const lt = html.indexOf("<", pos);
    if (lt < 0) {
      out += html.slice(pos);
      break;
    }
    out += html.slice(pos, lt);
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      pos = end < 0 ? html.length : end + 3;
      continue;
    }
    const gt = html.indexOf(">", lt + 1);
    if (gt < 0) break;
    const tag = html.slice(lt + 1, gt);
    const name = (tag.match(/^\/?[a-zA-Z][a-zA-Z0-9]{0,10}/)?.[0] ?? "").toLowerCase();
    pos = gt + 1;
    if (name === "script" || name === "style") {
      const close = lower.indexOf(`</${name}`, pos);
      if (close < 0) break;
      const closeEnd = html.indexOf(">", close);
      pos = closeEnd < 0 ? html.length : closeEnd + 1;
      continue;
    }
    if (name === "a") {
      const m = tag.match(/\shref\s*=\s*("([^"]*)"|'([^']*)')/i);
      const href = m ? decodeEntities(m[2] ?? m[3] ?? "").trim() : "";
      if (/^https?:\/\//i.test(href) && !links.includes(href)) links.push(href);
    }
    if (BREAKS.has(name)) out += "\n";
  }
  const text = decodeEntities(out)
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, links };
}

export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${space > max * 0.5 ? cut.slice(0, space) : cut}…`;
}
