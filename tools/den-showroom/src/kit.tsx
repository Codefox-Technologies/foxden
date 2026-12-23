import { Children, Fragment, isValidElement, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { SectionDocs, sectionId } from "./documentation";
import { HeadBand } from "@brand/react/Frame";
import { PageHeader } from "@brand/react/feedback";
import { Accordion } from "@brand/react/Navigation";

/** The showroom's own page furniture: a section, a captioned specimen, a forced-state matrix. */

const IN_USE = "in-use";
const wideQuery = typeof window === "undefined" ? undefined : window.matchMedia("(min-width: 1280px)");
const watchWide = (listener: () => void) => {
  wideQuery?.addEventListener("change", listener);
  return () => wideQuery?.removeEventListener("change", listener);
};

/** The page's contents, read from its own children: "In use", then every Section in order. */
type ContentsItem = { id: string; label: string };
function contentsOf(children: ReactNode): ContentsItem[] {
  const items: ContentsItem[] = [];
  Children.forEach(children, child => {
    if (!isValidElement<{ title?: string; children?: ReactNode }>(child)) return;
    if (child.type === InUse) items.push({ id: IN_USE, label: "In use" });
    else if (child.type === Section && child.props.title) items.push({ id: sectionId(child.props.title), label: child.props.title });
    else if (child.type === Fragment) items.push(...contentsOf(child.props.children));
  });
  return items;
}

/** The page's contents: a sticky column on wide screens, a disclosure above the content on narrow ones. */
function Contents({ items }: { items: ContentsItem[] }) {
  const wide = useSyncExternalStore(watchWide, () => wideQuery?.matches ?? true, () => true);
  // The showroom routes by hash, so a contents link scrolls instead of changing the address.
  const nav = <nav className="sr-contents-nav" aria-label="On this page"><ol>{items.map(item => <li key={item.id}><a href={`#${item.id}`} onClick={event => { event.preventDefault(); document.getElementById(item.id)?.scrollIntoView(); }}>{item.label}</a></li>)}</ol></nav>;
  return wide
    ? <aside className="sr-contents">{nav}</aside>
    : <div className="sr-contents"><Accordion items={[{ value: "contents", title: "On this page", meta: `${items.length} sections`, content: nav }]} /></div>;
}

/** A page: the head band (the species' palest wash, the title in its deep), then its contents and the working surface. */
export function Page({ title, lede, children }: { title: string; lede?: ReactNode; children: ReactNode }) {
  const contents = contentsOf(children);
  return (
    <>
      <HeadBand composition="collection">
        <PageHeader title={title} description={lede} />
      </HeadBand>
      <div className="sr-page-frame">
        <div className="sr-page-layout" data-contents={contents.length > 2 || undefined}>
          {contents.length > 2 && <Contents items={contents} />}
          <div className="sr-page">{children}</div>
        </div>
      </div>
    </>
  );
}

/** The page's composed, realistic example, first under the head: what this page's components build together. */
export function InUse({ children }: { children: ReactNode }) {
  return (
    <section className="sr-in-use" id={IN_USE} aria-labelledby={`${IN_USE}-label`}>
      <p className="sr-in-use-label" id={`${IN_USE}-label`}>In use</p>
      {children}
    </section>
  );
}

export function Section({ title, lede, children }: { title: string; lede?: ReactNode; children: ReactNode }) {
  return (
    <section className="sr-section" id={sectionId(title)}>
      <h2 className="fx-card-title sr-h2">{title}</h2>
      {lede && <p className="sr-lede fx-hint">{lede}</p>}
      {children}
      <SectionDocs title={title} />
    </section>
  );
}

export function Specimen({ caption, children, wide = false }: { caption: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className={`sr-specimen${wide ? " sr-wide" : ""}`}>
      <p className="sr-caption">{caption}</p>
      {children}
    </div>
  );
}

/**
 * An overlay's open state, drawn in the page. The real dialog, drawer, popover
 * or tooltip opens in the top layer, where no page can hold it still, so this
 * is its picture: a stage standing in for the window (dimmed behind a modal),
 * holding the surface in its own classes. It is inert, and every one sits
 * beside a trigger that opens the real component. `edge` lays a drawer
 * against that side of the stage; `align` places a floating panel under its
 * trigger.
 */
export function OpenStage({ modal = false, edge, align = "start", children }: { modal?: boolean; edge?: "start" | "end"; align?: "start" | "center" | "end"; children: ReactNode }) {
  return (
    <div className="sr-stage" data-modal={modal || undefined} data-edge={edge} data-align={align} inert>
      {children}
    </div>
  );
}

const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';

/** Drawn and not hidden: a measuring clone (visibility hidden, inert) never counts. */
function shown(el: Element): boolean {
  if (el.closest("[inert]") || !el.getClientRects().length) return false;
  return getComputedStyle(el).visibility !== "hidden";
}

/** An explicit target (`target`, else `[data-force-target]`), else the first focusable element a person can reach. */
function forceTarget(root: HTMLElement, target?: string): Element | undefined {
  const all = (selector: string) => Array.from(root.querySelectorAll(selector));
  const named = all(target ?? "[data-force-target]");
  if (named.length) return named.find(shown) ?? named[0];
  if (target) return undefined;
  return all(FOCUSABLE).find(el => shown(el) && !el.closest('[aria-hidden="true"]')) ?? Array.from(root.children).find(shown) ?? root.firstElementChild ?? undefined;
}

function stateEvent(type: string): Event {
  if (type.startsWith("pointer")) return new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "mouse" });
  if (type.startsWith("focus")) return new FocusEvent(type, { bubbles: true });
  return new Event(type, { bubbles: true });
}

/**
 * Puts `data-force` on one element its child renders, so the forced-state
 * copy of the stylesheets (sheets.tsx) draws that state: the lab's devtools
 * trick, on the real components, with no prop added to them. The element is
 * `target` or a `[data-force-target]` when the specimen names one, otherwise
 * the first visible, focusable element that is not aria-hidden, so a hidden
 * measuring clone is never the one marked. It follows the child as it
 * re-renders (a control that appears after hydration, a chart drawn after
 * measuring). `events` fires the component's own handlers for the part of a
 * state no stylesheet can draw, such as a chart readout on hover or focus.
 */
export function Force({ state, target, events, children }: { state?: string; target?: string; events?: readonly string[]; children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const fired = events?.join(" ") ?? "";
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || !state) return;
    let marked: Element | undefined;
    const apply = () => {
      const el = forceTarget(root, target);
      if (el === marked) return;
      marked?.removeAttribute("data-force");
      marked = el;
      if (!el) return;
      el.setAttribute("data-force", state);
      for (const type of fired.split(" ").filter(Boolean)) el.dispatchEvent(stateEvent(type));
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(root, { childList: true, subtree: true });
    return () => { observer.disconnect(); marked?.removeAttribute("data-force"); };
  }, [state, target, fired]);
  return (
    <span ref={ref} className="sr-force" style={{ display: "contents" }}>
      {children}
    </span>
  );
}

export type StateColumn = { label: string; force?: string; props?: Record<string, unknown> };

export const STANDARD_STATES: StateColumn[] = [
  { label: "Rest" },
  { label: "Hover", force: "hover" },
  { label: "Focus", force: "focus" },
  { label: "Pressed", force: "hover pressed" },
  { label: "Disabled", props: { disabled: true } },
];

/** One row per control, one column per state, each cell the real component forced into it. `nameWidth` and
 * `columnMin` let a matrix of small controls fit its specimen instead of scrolling. */
export function States({
  columns = STANDARD_STATES,
  rows,
  nameWidth = 150,
  columnMin = 200,
}: {
  columns?: StateColumn[];
  rows: Array<{ name: string; render: (props: Record<string, unknown>) => ReactNode }>;
  nameWidth?: number;
  columnMin?: number;
}) {
  return (
    <div className="sr-states-wrap">
      <div className="sr-states" role="table" aria-label="Every state, forced" style={{ gridTemplateColumns: `${nameWidth}px repeat(${columns.length}, minmax(${columnMin}px, 1fr))` }}>
        <div role="row" style={{ display: "contents" }}>
          <span role="columnheader" className="sr-state-name">
            <span className="fx-sr-only">Control</span>
          </span>
          {columns.map((c) => (
            <span key={c.label} role="columnheader" className="sr-state-name">
              {c.label}
            </span>
          ))}
        </div>
        {rows.map((row) => (
          <div key={row.name} role="row" style={{ display: "contents" }}>
            <span role="rowheader" className="sr-state-name">
              {row.name}
            </span>
            {columns.map((c) => (
              <div key={c.label} role="cell" className="sr-state-cell">
                <Force state={c.force}>{row.render(c.props ?? {})}</Force>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/* WCAG 2.x contrast, read from the live cascade (so it is the browser's value, never a typed one). */
const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
export function contrast(a: string, b: string): number {
  if (!/^#[0-9a-f]{6}$/i.test(a) || !/^#[0-9a-f]{6}$/i.test(b)) return NaN;
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** A custom property's value on an element, as a lowercase #rrggbb when it is a colour. */
export function readVar(el: Element | null, name: string): string {
  if (!el) return "";
  return getComputedStyle(el).getPropertyValue(name).trim().toLowerCase();
}
