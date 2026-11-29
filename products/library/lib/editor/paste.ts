/**
 * Pasted HTML from Google Docs, Word and email, rewritten into the HTML the editor's schema reads
 * (design §6.1: paste keeps tables, lists, checklists and links). Whatever has no markdown form is
 * mapped onto the nearest block that has one: a shaded or bordered box becomes a callout, a merged
 * cell an ordinary one, a cell's paragraphs one line; colour, fonts, underline and highlight go.
 *
 * What the two editors put on the clipboard: Google Docs wraps everything in a
 * `<b id="docs-internal-guid-…" style="font-weight:normal">`, styles every run inline, nests a
 * sub-list as a sibling of its parent item, and marks a checklist item `role="checkbox"
 * aria-checked`. Word writes `mso-` classes and styles, lists as paragraphs with
 * `mso-list:lN levelM` and a bullet in an `mso-list:Ignore` span inside `<![if !supportLists]>`,
 * checkboxes as ☐ and ☒, and wraps its fragment in conditional comments.
 */

const CHECKBOX = /^\s*([☐☑☒✓✔]|\[( |x|X)\])\s*/u;
const BLOCKS = "p, div, h1, h2, h3, h4, h5, h6, li, ul, ol, blockquote, pre, table, aside";

export function normalizePastedHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const body = doc.body;

  // Comments (Word's conditional ones included), styles, Office XML and empty Office paragraphs.
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_COMMENT);
  const comments: Node[] = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  comments.forEach((c) => c.parentNode?.removeChild(c));
  body.querySelectorAll("style, meta, script, xml, title").forEach((el) => el.remove());
  [...body.getElementsByTagName("*")].filter((el) => el.tagName.includes(":")).forEach((el) => unwrap(el));
  body.querySelectorAll('[style*="mso-list:Ignore"], [style*="mso-list: Ignore"]').forEach((el) => {
    // Word's bullet or number: kept as a data attribute on its paragraph so the list can know its kind.
    const p = el.closest("p");
    if (p && !p.dataset.bullet) p.dataset.bullet = (el.textContent ?? "").replace(/\s+/g, "");
    el.remove();
  });

  // Google Docs' wrapper.
  body.querySelectorAll('b[id^="docs-internal-guid"]').forEach((el) => unwrap(el));

  wordLists(doc);
  // Google Docs nests a sub-list beside its parent item, not in it.
  body.querySelectorAll("ul > ul, ul > ol, ol > ul, ol > ol").forEach((list) => {
    const item = list.previousElementSibling;
    if (item?.tagName === "LI") item.appendChild(list);
  });
  checklists(body);
  callouts(doc);
  tables(doc);

  // Monospace runs are code; empty paragraphs (Word's `&nbsp;` spacers) are nothing.
  body.querySelectorAll<HTMLElement>("span[style]").forEach((span) => {
    if (/font-family:[^;]*(courier|consolas|mono)/i.test(span.getAttribute("style") ?? "") && span.closest("pre, code") === null) {
      const code = doc.createElement("code");
      code.textContent = span.textContent;
      span.replaceWith(code);
    }
  });
  body.querySelectorAll("p").forEach((p) => {
    if (!(p.textContent ?? "").replace(/[\s ]/g, "") && !p.querySelector("img")) p.remove();
  });
  return body.innerHTML;
}

function unwrap(el: Element) {
  el.replaceWith(...Array.from(el.childNodes));
}

/** Word's list paragraphs (`mso-list:lN levelM`) into nested lists. */
function wordLists(doc: Document) {
  const paragraphs = [...doc.body.querySelectorAll<HTMLElement>("p")].filter((p) => /mso-list:\s*l\d+\s+level\d+/i.test(p.getAttribute("style") ?? ""));
  let stack: { level: number; list: HTMLElement }[] = [];
  let last: HTMLElement | null = null;
  for (const p of paragraphs) {
    const level = Number(/level(\d+)/i.exec(p.getAttribute("style")!)![1]);
    const ordered = /^[\da-zA-Z]{1,4}[.)]$/.test(p.dataset.bullet ?? "");
    const item = doc.createElement("li");
    item.append(...Array.from(p.childNodes));
    // A run of list paragraphs ends where anything else stands between two of them.
    if (!last || p.previousElementSibling !== last) stack = [];
    while (stack.length && stack[stack.length - 1]!.level > level) stack.pop();
    let top = stack[stack.length - 1];
    if (!top || top.level < level) {
      const list = doc.createElement(ordered ? "ol" : "ul");
      if (top) (top.list.lastElementChild ?? top.list).appendChild(list);
      else p.before(list);
      top = { level, list };
      stack.push(top);
    }
    top.list.appendChild(item);
    last = p;
    // Keep the paragraph in place (empty) until the run ends, so the next one can see it is adjacent.
    p.replaceChildren();
    p.dataset.listed = "";
  }
  doc.body.querySelectorAll("p[data-listed]").forEach((p) => p.remove());
}

/** Google Docs' `role="checkbox"` items and ☐/☒ items become task items. */
function checklists(body: HTMLElement) {
  body.querySelectorAll<HTMLElement>("li").forEach((li) => {
    let checked: boolean | null = null;
    if (li.getAttribute("role") === "checkbox") {
      checked = li.getAttribute("aria-checked") === "true";
      li.querySelectorAll(':scope > img, :scope > [aria-roledescription="checkbox"]').forEach((el) => el.remove());
    } else {
      const text = firstText(li);
      const m = text && CHECKBOX.exec(text.data);
      if (text && m) {
        checked = m[1] !== "☐" && m[1] !== "[ ]";
        text.data = text.data.slice(m[0].length);
      }
    }
    if (checked === null) return;
    // Google Docs strikes a ticked item through; the tick says it already.
    if (checked) li.querySelectorAll<HTMLElement>("[style]").forEach((el) => { if (/line-through/.test(el.style.textDecoration)) el.style.textDecoration = "none"; });
    li.removeAttribute("role");
    li.removeAttribute("aria-checked");
    li.dataset.type = "taskItem";
    li.dataset.checked = String(checked);
  });
}

function firstText(el: Element): Text | null {
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const t = walker.currentNode as Text;
    if (t.data.trim()) return t;
  }
  return null;
}

function shaded(el: HTMLElement): boolean {
  const style = el.getAttribute("style") ?? "";
  const background = /background(?:-color)?:\s*([^;]+)/i.exec(style)?.[1]?.trim().toLowerCase();
  const filled = !!background && !/^(transparent|none|white|#fff(fff)?|rgba?\(255,\s*255,\s*255|inherit|initial)/.test(background);
  return filled || /(^|;)\s*border(-left)?:\s*solid/i.test(style) || el.getAttribute("bgcolor") !== null;
}

/** A shaded or bordered box (a 1x1 table, a Word border div, shaded paragraphs) becomes a callout. */
function callouts(doc: Document) {
  const aside = () => {
    const el = doc.createElement("aside");
    el.dataset.callout = "note";
    return el;
  };
  doc.body.querySelectorAll("table").forEach((table) => {
    const cells = table.querySelectorAll("td, th");
    if (cells.length !== 1) return;
    const box = aside();
    box.append(...Array.from(cells[0]!.childNodes));
    table.replaceWith(box);
  });
  doc.body.querySelectorAll<HTMLElement>("div").forEach((div) => {
    if (!shaded(div) || !div.querySelector(BLOCKS)) return;
    const box = aside();
    box.append(...Array.from(div.childNodes));
    div.replaceWith(box);
  });
  // Consecutive shaded paragraphs make one callout.
  let box: HTMLElement | null = null;
  doc.body.querySelectorAll<HTMLElement>("p").forEach((p) => {
    if (!shaded(p) || p.closest("aside, td, th, li")) { box = null; return; }
    if (!box || box.nextElementSibling !== p) {
      box = aside();
      p.before(box);
    }
    box.appendChild(p);
  });
}

/** Tables as GFM holds them: a header row, one line of inline content per cell, no merged cells. */
function tables(doc: Document) {
  doc.body.querySelectorAll("table").forEach((table) => {
    table.querySelectorAll("colgroup, caption").forEach((el) => el.remove());
    const rows = [...table.querySelectorAll("tr")].filter((tr) => tr.closest("table") === table);
    if (!table.querySelector("th") && rows[0]) {
      rows[0].querySelectorAll(":scope > td").forEach((td) => {
        const th = doc.createElement("th");
        th.append(...Array.from(td.childNodes));
        td.replaceWith(th);
      });
    }
    // A header cell is bold already: the bold the source drew on it is not a mark of its own.
    table.querySelectorAll("th b, th strong").forEach((el) => unwrap(el));
    table.querySelectorAll<HTMLElement>("th [style]").forEach((el) => el.style.removeProperty("font-weight"));
    table.querySelectorAll<HTMLElement>("td, th").forEach((cell) => {
      cell.removeAttribute("colspan");
      cell.removeAttribute("rowspan");
      cell.querySelectorAll("br").forEach((br) => br.replaceWith(" "));
      // Every block in the cell gives up its inline content, the blocks separated by a space.
      let block: Element | null;
      while ((block = cell.querySelector(BLOCKS))) {
        const parts = Array.from(block.childNodes);
        block.replaceWith(...parts, " ");
      }
      cell.innerHTML = cell.innerHTML.replace(/\s+/g, " ").trim();
    });
  });
}
