"use client";

import { useEffect, useRef, useState } from "react";
import { anchorSlug, assignAnchors } from "@/lib/doc/anchors";
import { frontmatterRows } from "@/lib/editor/extensions";
import { shownProperties } from "@/lib/pages/properties";
import { Facts } from "@/packages/brand/react/Frame";

/** A heading of the doc: `depth` 0 for its sections, 1 and 2 for what is inside one. */
interface Heading { el: HTMLElement; text: string; depth: number }

/** Up to this many headings the outline shows them all; past it, a section's own show only while it is being read. */
const WHOLE_OUTLINE = 14;

/**
 * The doc's headings as an outline. A doc writes its sections at whatever level its writer chose (`#`, `##`), so depth
 * is counted from the shallowest level it uses, and a lone first heading above the rest (the page's title, written
 * again as its first line) is left out, with what is under it as the sections.
 */
export function outlineOf<T>(found: Array<{ el: T; text: string; level: number }>): Array<{ el: T; text: string; depth: number }> {
  let list = found.filter((h) => h.text);
  const top = () => Math.min(...list.map((h) => h.level));
  if (list.length > 1 && list[0]!.level === top() && list.filter((h) => h.level === list[0]!.level).length === 1) list = list.slice(1);
  if (!list.length) return [];
  const min = top();
  return list.map(({ el, text, level }) => ({ el, text, depth: Math.min(2, level - min) }));
}

/** How far under the top of the window a heading counts as the one being read. */
const READ_LINE = 120;

const same = (a: Heading[], b: Heading[]) => a.length === b.length && a.every((h, i) => h.el === b[i]!.el && h.text === b[i]!.text);

/**
 * The heading a section link names (`/p/<id>#<anchor>`, what `[[Page#Heading]]` opens), among the doc's own: anchors
 * are spelt over every top-level heading as the outline spells them (lib/doc/anchors.ts), its id or its words.
 */
function headingFor(card: HTMLElement, hash: string): HTMLElement | null {
  let wanted: string;
  try {
    wanted = decodeURIComponent(hash.replace(/^#/, ""));
  } catch {
    return null;
  }
  if (!wanted) return null;
  const all = [...card.querySelectorAll<HTMLElement>(":is(.ProseMirror, .lib-doc) > :is(h1, h2, h3, h4, h5, h6)[data-level]")];
  const ids = assignAnchors(all.map((el) => el.textContent?.trim() ?? ""));
  const at = ids.findIndex((id) => id === wanted);
  return all[at >= 0 ? at : ids.indexOf(anchorSlug(wanted))] ?? null;
}

/**
 * What the reading column's right-hand side says about the doc beside it (owner): "On this page", its
 * headings, the one being read marked as you scroll and each a way to it; then its properties (the frontmatter, which
 * the reading card no longer draws above the first sentence), each named in words and without the title and subtitle
 * the head already shows (`title` is the page's). Both are read from the card itself, so a live doc's
 * edits show here as they are made. Drawn first in the page's aside (app/(app)/p/[id]/page.tsx); on a page under
 * 900px wide the aside sits under the card and the outline steps aside (den-v9.css).
 */
export function ReadingAside({ title }: { title: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [source, setSource] = useState<string | null>(null);
  const [current, setCurrent] = useState(-1);

  useEffect(() => {
    const card = ref.current?.closest(".lib-read")?.querySelector<HTMLElement>("[data-reading]");
    if (!card) return;
    // A section link lands once, when its heading is first drawn.
    let landing = window.location.hash;
    const read = () => {
      const target = landing ? headingFor(card, landing) : null;
      if (target) {
        landing = "";
        target.scrollIntoView({ block: "start" });
      }
      const found = outlineOf([...card.querySelectorAll<HTMLElement>(":is(.ProseMirror, .lib-doc) > :is(h1, h2, h3, h4)")]
        .map((el) => ({ el, text: el.textContent?.trim() ?? "", level: Number(el.tagName.slice(1)) })));
      setHeadings((was) => (same(was, found) ? was : found));
      setSource(card.querySelector<HTMLElement>(".lib-frontmatter[data-source]")?.dataset.source ?? null);
    };
    read();
    const watch = new MutationObserver(read);
    watch.observe(card, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["data-source"] });
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    if (headings.length < 2) return;
    let frame = 0;
    const spy = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        let at = -1;
        headings.forEach((h, i) => {
          if (h.el.getBoundingClientRect().top <= READ_LINE) at = i;
        });
        setCurrent(at);
      });
    };
    spy();
    window.addEventListener("scroll", spy, { passive: true });
    window.addEventListener("resize", spy);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", spy);
      window.removeEventListener("resize", spy);
    };
  }, [headings]);

  const rows = source ? shownProperties(source, { title }) : [];
  // Frontmatter it cannot read as rows is shown as written, rather than lost.
  const unread = !!source && frontmatterRows(source).length === 0;
  // The heading being read, among the headings there are now: the live page takes the saved text's place as it
  // arrives, and for a moment the outline is shorter than the place last marked (owner's preview: the
  // whole page fell over there).
  const reading = current < headings.length ? current : -1;
  // The doc's sections, and in a long doc the headings inside the one being read only: its outline stays short.
  const section = (i: number) => {
    let at = i;
    while (at >= 0 && headings[at]!.depth !== 0) at--;
    return at;
  };
  const open = reading >= 0 ? section(reading) : -1;
  const whole = headings.length <= WHOLE_OUTLINE;
  const shown = headings.map((h, i) => ({ h, i })).filter(({ h, i }) => h.depth === 0 || whole || section(i) === open);
  return (
    <div ref={ref} className="lib-read-aside-head">
      {headings.length > 1 && (
        <nav className="lib-outline" aria-labelledby="lib-outline-title">
          <h2 id="lib-outline-title" className="lib-aside-title">On this page</h2>
          <ol>
            {shown.map(({ h, i }) => (
              <li key={i} data-depth={h.depth}>
                <button
                  type="button"
                  aria-current={i === reading ? "location" : undefined}
                  onClick={() => {
                    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
                    h.el.scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" });
                  }}
                >
                  {h.text}
                </button>
              </li>
            ))}
          </ol>
        </nav>
      )}
      {(rows.length > 0 || unread) && (
        <section className="lib-aside-section" aria-labelledby="lib-properties-title">
          <h2 id="lib-properties-title" className="lib-aside-title">Properties</h2>
          {rows.length ? (
            <Facts items={rows.map(({ key, label, value }) => ({ key, label, value: value || "None" }))} />
          ) : (
            <pre className="lib-frontmatter-source"><code>{source}</code></pre>
          )}
        </section>
      )}
    </div>
  );
}
