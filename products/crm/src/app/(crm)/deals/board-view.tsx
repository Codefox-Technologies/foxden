"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { cx } from "@/components/ui";
import { edgeSpeed } from "./edge-scroll";
import styles from "./opportunities.module.css";

/** A column as the stage map names it: its key on the board, its name, how many cards. */
export interface MapItem {
  key: string;
  label: string;
  count: number;
  /** The count's tag class, as the column's own count wears it. */
  tone: string;
}

/** Marks `target` with whether `el` has more to show before and after what is in view. */
const markEdges = (el: HTMLElement, target: HTMLElement) => {
  target.toggleAttribute("data-more-before", el.scrollLeft > 1);
  target.toggleAttribute("data-more-after", el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
};

const smooth = (): ScrollBehavior =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";

/**
 * The board's scroll area (Dorian: "improve the scrolling user
 * experience"). Over it, from 1280px, the stage map: a chip per column that
 * scrolls the board to it, the columns in view raised, like a minimap. The
 * edges fade while more columns wait that side. While a card is in the air,
 * holding it near the board's left or right edge scrolls the board, and near
 * a column's top or bottom scrolls the column.
 */
export function BoardScroller({
  items,
  dragging,
  children,
}: {
  items: MapItem[];
  dragging: boolean;
  children: ReactNode;
}) {
  const t = useTranslations("deals.list.board");
  const board = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const map = useRef<HTMLElement>(null);
  // The keys of the columns at least half in view, joined, so an unchanged
  // view sets the same string and React skips the redraw.
  const [inView, setInView] = useState("");
  const columnKeys = items.map((i) => i.key).join("|");

  useEffect(() => {
    const el = board.current;
    const wrap = frame.current;
    if (!el || !wrap) return;
    let pending = 0;
    const measure = () => {
      pending = 0;
      const box = el.getBoundingClientRect();
      markEdges(el, wrap);
      const seen = [...el.querySelectorAll<HTMLElement>(":scope > [data-col]")].filter((col) => {
        const r = col.getBoundingClientRect();
        return Math.min(box.right, r.right) - Math.max(box.left, r.left) >= r.width / 2;
      });
      setInView(seen.map((col) => col.dataset.col).join("|"));
    };
    const schedule = () => {
      if (!pending) pending = requestAnimationFrame(measure);
    };
    measure();
    el.addEventListener("scroll", schedule, { passive: true });
    const observer = new ResizeObserver(schedule);
    observer.observe(el);
    return () => {
      cancelAnimationFrame(pending);
      el.removeEventListener("scroll", schedule);
      observer.disconnect();
    };
  }, [columnKeys]);

  // The map follows the board: the chips in view stay in sight when the map
  // itself is wider than its row.
  useEffect(() => {
    const nav = map.current;
    if (!nav) return;
    const shown = [...nav.querySelectorAll<HTMLElement>("[data-in-view]")];
    const first = shown[0];
    const last = shown[shown.length - 1];
    if (first && last) {
      if (first.offsetLeft < nav.scrollLeft) nav.scrollLeft = first.offsetLeft - 4;
      else if (last.offsetLeft + last.offsetWidth > nav.scrollLeft + nav.clientWidth) {
        nav.scrollLeft = last.offsetLeft + last.offsetWidth - nav.clientWidth + 4;
      }
    }
    markEdges(nav, nav);
  }, [inView]);

  // A map wider than its row can also be scrolled by hand: keep its fades true.
  useEffect(() => {
    const nav = map.current;
    if (!nav) return;
    const mark = () => markEdges(nav, nav);
    nav.addEventListener("scroll", mark, { passive: true });
    const observer = new ResizeObserver(mark);
    observer.observe(nav);
    return () => {
      nav.removeEventListener("scroll", mark);
      observer.disconnect();
    };
  }, [columnKeys]);

  // Edge scrolling under a drag. The pointer is read off every dragover on the
  // page (the board's own stop at its edge), and a frame loop moves the board
  // and the column under it for as long as the card is held there, since a
  // still pointer sends no new events in every browser.
  useEffect(() => {
    const el = board.current;
    if (!dragging || !el) return;
    let point: { x: number; y: number } | null = null;
    const track = (e: DragEvent) => {
      point = { x: e.clientX, y: e.clientY };
    };
    window.addEventListener("dragover", track);
    let frameId = requestAnimationFrame(function step() {
      if (point) {
        const box = el.getBoundingClientRect();
        if (point.y >= box.top && point.y <= box.bottom) el.scrollLeft += edgeSpeed(point.x, box.left, box.right);
        // The column level with the pointer, unless the pointer is on Won or
        // Lost, which wait at the foot of the screen mid-drag: there the
        // column ends where they start.
        const x = point.x;
        const bar = document.querySelector("[data-drop-bar]");
        const onBar = bar?.contains(document.elementFromPoint(point.x, point.y) ?? null);
        const col = onBar
          ? undefined
          : [...el.querySelectorAll<HTMLElement>(":scope > [data-col]")].find((c) => {
              const r = c.getBoundingClientRect();
              return x >= r.left && x <= r.right;
            });
        if (col) {
          const top = col.querySelector("header")?.getBoundingClientRect().bottom ?? col.getBoundingClientRect().top;
          const end = Math.min(col.getBoundingClientRect().bottom, bar?.getBoundingClientRect().top ?? Infinity);
          col.scrollTop += edgeSpeed(point.y, top, end, 48, 14);
        }
      }
      frameId = requestAnimationFrame(step);
    });
    return () => {
      cancelAnimationFrame(frameId);
      window.removeEventListener("dragover", track);
    };
  }, [dragging]);

  const go = (key: string) => {
    const el = board.current;
    const col = el?.querySelector<HTMLElement>(`:scope > [data-col="${CSS.escape(key)}"]`);
    if (!el || !col) return;
    const left = col.getBoundingClientRect().left - el.getBoundingClientRect().left + el.scrollLeft - 4;
    el.scrollTo({ left, behavior: smooth() });
    // Keyboard users carry on in that column: Tab reaches its first card.
    col.focus({ preventScroll: true });
  };

  const seen = new Set(inView.split("|"));
  return (
    <>
      {items.length > 1 ? (
        <nav ref={map} aria-label={t("map")} className={styles.map}>
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              title={item.label}
              data-in-view={seen.has(item.key) || undefined}
              className={styles.mapChip}
              onClick={() => go(item.key)}
            >
              <span>{item.label}</span>
              <span className={cx("rounded-full px-1.5 py-0.5 text-[0.6875rem] leading-none tabular-nums", item.tone)}>{item.count}</span>
            </button>
          ))}
        </nav>
      ) : null}
      <div ref={frame} className={styles.boardFrame}>
        <div ref={board} className={styles.board} data-board>
          {children}
        </div>
      </div>
    </>
  );
}
