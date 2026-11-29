// G5, one frame: the frame's measures are identical across a product's
// screens, at each size. It checks that a measure agrees with itself, never
// what the measure is (taste first: no gate decides a size).
import { named, settle, visit } from './gate.mjs';

export const SIZES = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];

/** What the frame is measured from; a product on the library's classes needs none of these. */
export const FRAME_SELECTORS = {
  title: '.fx-page-title',
  band: '.fx-head-band',
  head: '.fx-page-head',
  buttons: '.fx-page-head .fx-page-actions :is(.fx-btn, .fx-icon-btn, button, a[role="button"])',
  controls: 'button, input, select, textarea, [role="button"], .fx-btn',
};

/**
 * A band part's rows, top to bottom, from the boxes it draws (its lines of text,
 * its title's lines and its controls): boxes that overlap are one row, and a row
 * holding a control is "controls", else one holding the title is "title", any
 * other "text". A head whose title or description wraps to two lines, or whose
 * actions a phone lays on a row of their own (the brand's container query under
 * 640px), holds more than one that does not.
 */
export function rowsOf(boxes) {
  const rows = [];
  for (const box of [...boxes].sort((a, b) => a.top - b.top)) {
    const last = rows.at(-1);
    if (last && box.top < last.bottom - 1) {
      last.bottom = Math.max(last.bottom, box.bottom);
      last.control ||= box.control;
      last.title ||= box.title;
    } else rows.push({ ...box });
  }
  return rows.map((row) => (row.control ? 'controls' : row.title ? 'title' : 'text'));
}

/** What a band holds, as the kind it is compared within: its composition, then each part with its rows. */
export const bandKind = (composition, parts) => `${composition}: ${parts.map((part) => `${part.name} (${rowsOf(part.boxes).join(', ')})`).join(' + ')}`;

function measure(selectors) {
  const box = (node) => node?.getBoundingClientRect();
  const title = box(document.querySelector(selectors.title));
  const bandNode = document.querySelector(selectors.band);
  const band = box(bandNode);
  const head = box(document.querySelector(selectors.head));
  const buttons = [...document.querySelectorAll(selectors.buttons)].filter((node) => node.offsetParent !== null).map((node) => Math.round(box(node).height));
  // Each part's drawn boxes: its lines of text (the title's marked), and its controls whole. A box under 4px is a
  // visually hidden label.
  const boxesOf = (part) => {
    const boxes = [];
    const walker = document.createTreeWalker(part, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const rects = node.nodeType === Node.TEXT_NODE
        ? (node.textContent.trim() ? (() => { const range = document.createRange(); range.selectNodeContents(node); return [...range.getClientRects()]; })() : [])
        : node.matches(selectors.controls) ? [node.getBoundingClientRect()] : [];
      const title = node.nodeType === Node.TEXT_NODE && !!node.parentElement?.closest(selectors.title);
      for (const rect of rects) if (rect.width > 0 && rect.height >= 4) boxes.push({ top: rect.top, bottom: rect.bottom, control: node.nodeType !== Node.TEXT_NODE, title });
    }
    return boxes;
  };
  return {
    title: title && { x: Math.round(title.left), y: Math.round(title.top + scrollY) },
    band: band && {
      height: Math.round(band.height),
      composition: bandNode.dataset.composition ?? 'band',
      // A band is compared only with bands of its composition holding the same parts (head, scope line, figures...)
      // on the same rows, since those are what a band's height is made of: the frame is the band around them.
      parts: [...bandNode.children].map((child) => ({ name: child.classList[0] ?? child.tagName.toLowerCase(), boxes: boxesOf(child) })),
    },
    left: head && Math.round(head.left),
    right: head && Math.round(innerWidth - head.right),
    buttons: [...new Set(buttons)],
  };
}

const mode = (values) => {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
};

/**
 * Measures every route at every size and fails on any that differs from the
 * rest of its frame: the title's x and the head's left and right content
 * edges across every route, the title's y and the head band's height within
 * a composition (and, for the band, what it holds: its parts and the rows
 * each takes, `rowsOf`), and the head buttons' height. `routes` is one frame, or `{ name: routes }` for a product with
 * more than one (a list beside a record is its own frame). `tolerance` is in
 * CSS pixels.
 */
export async function frame(page, { routes, sizes = SIZES, tolerance = 1, selectors = {}, ready, open } = {}) {
  const pick = { ...FRAME_SELECTORS, ...selectors };
  const frames = Array.isArray(routes) ? { '': routes } : routes;
  const problems = [];
  const original = page.viewportSize();
  for (const size of sizes) {
    await page.setViewportSize(size);
    for (const [name, list] of Object.entries(frames)) {
      const rows = [];
      for (const route of list) {
        await visit(page, route, { ready, open });
        const row = await page.evaluate(measure, pick);
        if (row.band) row.band.kind = bandKind(row.band.composition, row.band.parts);
        rows.push({ route, ...row });
      }
      const at = `${size.width} x ${size.height}${name ? `, ${name}` : ''}`;
      for (const row of rows.filter((r) => !r.title)) problems.push(`${at}, ${named(row.route)}: no page title (${pick.title})`);
      const compare = (label, value, among = rows) => {
        const present = among.filter((row) => value(row) !== undefined && value(row) !== null);
        const common = mode(present.map(value));
        for (const row of present) if (Math.abs(value(row) - common) > tolerance) problems.push(`${at}: ${label} is ${value(row)} on ${named(row.route)}, ${common} on ${present.filter((r) => Math.abs(value(r) - common) <= tolerance).map((r) => named(r.route)).join(', ')}`);
      };
      compare('the title x', (row) => row.title?.x);
      compare('the head left edge', (row) => row.left);
      compare('the head right edge', (row) => row.right);
      for (const composition of new Set(rows.map((row) => row.band?.composition))) compare(`the title y (${composition ?? 'no band'})`, (row) => row.title?.y, rows.filter((row) => row.band?.composition === composition));
      for (const kind of new Set(rows.map((row) => row.band?.kind).filter(Boolean))) compare(`the head band height (${kind})`, (row) => row.band?.height, rows.filter((row) => row.band?.kind === kind));
      const heights = rows.flatMap((row) => row.buttons.map((height) => ({ route: row.route, height })));
      const common = mode(heights.map((b) => b.height));
      for (const b of heights) if (Math.abs(b.height - common) > tolerance) problems.push(`${at}: a head button is ${b.height}px high on ${named(b.route)}, ${common}px elsewhere`);
    }
  }
  if (original) await page.setViewportSize(original);
  return settle('G5 one frame', problems, Object.values(frames).flat().length * sizes.length);
}
