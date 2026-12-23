"use client";

import NextLink from "next/link";
import { useRouter } from "next/navigation";
import { Children, Fragment, isValidElement, useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { HeadBand } from "@/packages/brand/react/Frame";
import { HeadActions } from "@/packages/brand/react/HeadActions";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Icon } from "@/packages/brand/react/icons";
import { Tabs } from "@/packages/brand/react/Tabs";
import { loadingShapeFor } from "./loading-shapes";
import { usePageFrame } from "./page-frame";
import type { NavPage } from "./nav/types";

/**
 * Growth's one page head (the design trial's band): the library's `HeadBand` on the species' wash with no
 * texture, and in it the library's `PageHeader` (an eyebrow, the title in Sora in the species' deep, one line, the
 * actions at the trailing edge), then the rail row's section links when the page is one of its list pages.
 *
 * The eyebrow is the trail to the page when the page sits below a list (Campaigns, then the campaign), so the top
 * bar's crumbs are not drawn above a page that has a head (`app/globals.css`); pass `eyebrow` to say something else
 * (Home's date), or `back` for a page that has a way back of its own. The section links are the library's linked
 * `Tabs`, from the rail (`./rail.ts`): People's Contacts, Segments, Topics, Do not mail and Imports, and the rest.
 */
export type PageHeadProps = Omit<ComponentProps<typeof PageHeader>, "size"> & {
  /** The band's composition, as `HeadBand` names it; `overview` sets the larger title (Home, Studio). */
  composition?: ComponentProps<typeof HeadBand>["composition"];
  /** The band runs the window's width (the calendar, an editor) instead of the page column. */
  wide?: boolean;
  /** A figure beside a section link's name, by its address (`{ "/segments": 12 }`). */
  counts?: Readonly<Record<string, number>>;
  /** More of the band under the head and the section links: key facts, a filter row. */
  band?: ReactNode;
};

/** The page column's width: the band's words and the body below it share one left edge (`PageBody`). */
export const PAGE_COLUMN = "var(--growth-column)";

/** How many page shapes are drawn (`PageLoading`): a head drawn while one is takes its place still. */
let shapesDrawn = 0;
/** For `PageLoading`'s effect: counts its shape in while drawn, and out just after it goes. */
export function shapeShown(): () => void {
  shapesDrawn += 1;
  return () => {
    setTimeout(() => {
      shapesDrawn -= 1;
    }, 0);
  };
}

export function PageHead({ composition = "collection", wide = false, counts, band, eyebrow, back, className, actions, description, ...header }: PageHeadProps) {
  const frame = usePageFrame();
  // A shape's head rose in this very place and is still drawn: this one, landing in its place, stands still
  // (`page-loading.css`). Read once, on the client's first draw of this head.
  const [landed] = useState(() => typeof window !== "undefined" && shapesDrawn > 0);
  // A page's way back is the last step of its trail, never a "← Name" link of its own (the UI pass): the
  // address's crumbs, with the step `back` names (its real name and its address, a filter included) in its place.
  const steps = trailSteps(frame.crumbs.slice(0, -1), back);
  // The trail, unless the page says something else or is a list page (its tabs say where it is).
  const trail = eyebrow ?? (frame.tabs.length > 0 || steps.length === 0 ? undefined : (
    <span className="growth-trail">
      {steps.map((crumb, i) => (
        <Fragment key={`${i}-${crumb.href ?? ""}`}>
          {i > 0 ? <Icon name="chevron-right" size={12} /> : null}
          {crumb.href ? <NextLink href={crumb.href}>{crumb.label}</NextLink> : <span>{crumb.label}</span>}
        </Fragment>
      ))}
    </span>
  ));
  // The page's shape says whether a band follows the head, and whether a phone keeps its first control by the title.
  const shape = loadingShapeFor(frame.pathname);
  return (
    <HeadBand
      ref={shape.band ? (el: HTMLDivElement | null) => seeBand(el, frame.pathname) : undefined}
      composition={composition}
      maxWidth={wide ? undefined : PAGE_COLUMN}
      className={["growth-band", landed && "growth-band-landed", shape.beside && "growth-head-beside", className].filter(Boolean).join(" ")}
    >
      <PageHeader
        {...header}
        // A hub's description in words is held to one line (`app/globals.css`): the whole sentence is its title.
        description={typeof description === "string" && frame.tabs.length > 0 ? <span title={description}>{description}</span> : description}
        actions={headActions(actions)}
        eyebrow={trail}
        size={composition === "overview" ? "overview" : "default"}
      />
      {frame.tabs.length > 0 ? <SectionLinks label={frame.section ?? "Pages"} tabs={frame.tabs} counts={counts} /> : null}
      {band}
    </HeadBand>
  );
}

/** A head's actions, each fragment opened: what the page passed, in order. */
const flatActions = (n: ReactNode): ReactNode[] =>
  Children.toArray(n).flatMap((c) => (isValidElement(c) && c.type === Fragment ? flatActions((c.props as { children?: ReactNode }).children) : [c]));

/**
 * The head's actions: the last is the primary and stays in sight; with two or more before it, they fold behind
 * More in a head under 600px.
 */
export function headActions(actions: ReactNode): ReactNode {
  const all = flatActions(actions);
  if (all.length < 3) return actions;
  return <HeadActions primary={all.at(-1)}>{all.slice(0, -1)}</HeadActions>;
}

type Step = { label: ReactNode; href?: string };
const pathOf = (href?: string) => href?.split(/[?#]/)[0];

/** The trail's steps: the address's parents, the one `back` names replaced by it (or added last when none is). */
export function trailSteps(parents: readonly Step[], back?: { href: string; label: ReactNode } | null): Step[] {
  if (!back) return [...parents];
  let placed = false;
  const steps = parents.map((crumb) => {
    if (placed || pathOf(crumb.href) !== pathOf(back.href)) return crumb;
    placed = true;
    return { label: back.label, href: back.href };
  });
  return placed ? steps : [...steps, { label: back.label, href: back.href }];
}

/**
 * The section links' last figures, by address: a page's shape while it is read shows them, so the row does not shift
 * as the page lands. Kept on this device too (`growth:tab-counts`), so a new visit's first shape has them.
 */
const lastCounts = new Map<string, number>();
const COUNTS_KEY = "growth:tab-counts";
export const rememberedCounts = (): Readonly<Record<string, number>> => Object.fromEntries(lastCounts);
/** The figures and the bands kept on this device, read once the shell is drawn (never while a page is hydrated). */
export function recallCounts() {
  try {
    const kept = JSON.parse(localStorage.getItem(COUNTS_KEY) ?? "{}") as Record<string, unknown>;
    for (const [href, n] of Object.entries(kept)) if (typeof n === "number" && !lastCounts.has(href)) lastCounts.set(href, n);
    const bands = JSON.parse(localStorage.getItem(BANDS_KEY) ?? "{}") as Record<string, unknown>;
    for (const [path, had] of Object.entries(bands)) if (typeof had === "boolean" && !bandsSeen.has(path)) bandsSeen.set(path, had);
  } catch {
    // Nothing kept, or nothing readable: the figures come with the pages.
  }
}

/**
 * Whether a page's head last drew something under its description (`band`: a plan's goal meter, the practice AI's
 * note), by address, for the pages whose shape has a band: its shape while it is read draws the band only where the page did, so the body does not move
 * as the page lands. Kept on this device (`growth:head-bands`, the last 200 addresses); unknown until first seen.
 */
const bandsSeen = new Map<string, boolean>();
const BANDS_KEY = "growth:head-bands";
export const bandSeen = (pathname: string): boolean | undefined => bandsSeen.get(pathname);
function seeBand(el: HTMLDivElement | null, pathname: string) {
  // A shape's own head (inside its busy region) says nothing about the page.
  if (!el || el.closest('[aria-busy="true"]')) return;
  const had = [...el.children].some((c) => !c.matches(".fx-page-head, .growth-section-links"));
  if (bandsSeen.get(pathname) === had) return;
  bandsSeen.delete(pathname);
  bandsSeen.set(pathname, had);
  try {
    localStorage.setItem(BANDS_KEY, JSON.stringify(Object.fromEntries([...bandsSeen].slice(-200))));
  } catch {
    // A browser that keeps nothing: remembered for this visit only.
  }
}
function keepCounts(counts: Readonly<Record<string, number>>) {
  try {
    for (const [href, n] of Object.entries(counts)) lastCounts.set(href, n);
    localStorage.setItem(COUNTS_KEY, JSON.stringify(Object.fromEntries(lastCounts)));
  } catch {
    // A browser that keeps nothing (private mode, storage full): the figures stay for this visit only.
    for (const [href, n] of Object.entries(counts)) lastCounts.set(href, n);
  }
}

/**
 * The rail row's list pages as the library's linked tabs, moved between by the router. Its own component so the
 * router is asked for only where there are tabs to follow: a page drawn outside the app (a test's static render of a
 * record) has none.
 */
function SectionLinks({ label, tabs, counts }: { label: string; tabs: Array<NavPage & { active: boolean }>; counts?: Readonly<Record<string, number>> }) {
  const router = useRouter();
  useEffect(() => keepCounts(counts ?? {}), [counts]);
  // The tabs are the library's plain links, which Next does not read ahead as it does its own: asked for here, so a press
  // on one draws the next page's shape at once (`PageLoading`).
  const others = tabs.filter((t) => !t.active).map((t) => t.href).join(" ");
  useEffect(() => {
    for (const href of others.split(" ").filter(Boolean)) router.prefetch(href);
  }, [others, router]);
  return (
    <Tabs
      className="growth-section-links"
      label={label}
      flush
      value={tabs.find((t) => t.active)?.href}
      items={tabs.map((t) => ({ value: t.href, label: t.label, href: t.href, ...(counts?.[t.href] != null ? { count: counts[t.href] } : {}) }))}
      onNavigate={(href) => router.push(href)}
    />
  );
}

/** The page's body under its head: the page column (the band's own), or the window's width with `wide`. */
export function PageBody({ wide = false, className, ...props }: ComponentProps<"div"> & { wide?: boolean }) {
  return <div {...props} className={["growth-body", className].filter(Boolean).join(" ")} data-wide={wide || undefined} />;
}
