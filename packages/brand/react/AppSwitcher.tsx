"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { SuiteHome, SuiteLink } from "../../shared/src/apps/registry";
import { useLocale } from "./locale";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "./Popover";
import { recordOpen, useRankedApps } from "./suite-recents";
import { SUITE_HEADS } from "./suite-heads.data";

/**
 * What a row needs. A `SuiteLink` is one; so is a link to an app outside the
 * Codefox registry (a client's own suite), which has no `AppId`, no head and
 * no registry colour: it falls back to its two letters on the colour it passes.
 */
export type SwitcherLink = Pick<SuiteLink, "name" | "tagline" | "href" | "current" | "mark" | "color"> & {
  /** Stable key identifying the product in the menu. */
  id: string;
};

interface SuiteAnswer {
  links: readonly SuiteLink[];
  home: SuiteHome | null;
}

const NO_ANSWER: SuiteAnswer = { links: [], home: null };
let cache: Promise<SuiteAnswer> | null = null;

/** The whole answer of `/api/suite-links`, fetched once per page load and shared by every reader. */
function useSuiteAnswer(enabled: boolean): SuiteAnswer {
  const [answer, setAnswer] = useState<SuiteAnswer>(NO_ANSWER);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    cache ??= fetch("/api/suite-links", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : {}))
      .then((body: { links?: SuiteLink[]; home?: SuiteHome | null }) => ({ links: body.links ?? [], home: body.home ?? null }))
      .catch(() => {
        cache = null;
        return NO_ANSWER;
      });
    void cache.then((value) => live && setAnswer(value));
    return () => {
      live = false;
    };
  }, [enabled]);
  return answer;
}

/**
 * The rows from the product's own `/api/suite-links` (`suiteLinksResponse`), once per page load: the
 * switcher and the command palette (`SuiteKeys`) share this one fetch.
 */
export function useSuiteLinks(enabled: boolean): readonly SuiteLink[] {
  return useSuiteAnswer(enabled).links;
}

/** The suite's own mark for the collapsed rail: Vulpes, the fox genus every product belongs to. */
const SUITE_FOX = "library";

/** Machine-family heads draw their own ink tile; framing one in a second tile shrinks the glyph for nothing. */
const SELF_GROUNDED = new Set(["pulse", "management"]);

/** Past four heads the stack stops reading as heads and starts reading as a toolbar, so the rest fold into a count. */
const STACK_MAX = 4;

/**
 * The suite switcher, the one every product mounts in its Rail's `switcher`
 * slot as `variant="chevron"`: a chevron beside the logo, which costs the rail
 * no row of its own (`packages/brand/css/shell.css`, `fx-suite-*`). The
 * default `stack` variant is the older button: The button is the other
 * products' heads, overlapped, with no label of its own (the accessible name
 * is "Switch app"); collapsed, it is a single fox. The panel is the shared
 * Popover menu: arrows, Home/End, Enter, Escape, focus back to the button.
 *
 * `links` is computed on the server from `suiteLinks` (packages/shared
 * `apps/registry.ts`, which reads `originFor`) and handed down, so origin
 * variables stay out of client JS and a product this box does not run is
 * absent rather than a dead row. With nowhere else to go it renders nothing:
 * a menu whose only row is the current app is a control that does nothing (a
 * standalone or white-labelled box).
 *
 * The art is `suite-heads.data.ts`, generated from `assets/den` and
 * `assets/machine`, so no product keeps a copy of any head.
 */
export function AppSwitcher<L extends SwitcherLink = SuiteLink>({ app, links: given, collapsed = false, variant = "stack", children, home }: {
  /** The product mounting it, as a registry id: the page it is on is the current row. */
  app: string;
  /** Rows to draw instead of fetching `/api/suite-links` (Pulse's web app, whose server is another origin). */
  links?: readonly L[];
  /** The rail is the 72px icon column: draw one fox in place of the stack. */
  collapsed?: boolean;
  /** `chevron` is the button alone, for the Rail's `switcher` slot beside the logo; the heads are in the menu. */
  variant?: "stack" | "chevron" | "lockup";
  /** `lockup`: the logo area the whole trigger wraps (the Rail passes its brand art). */
  children?: ReactNode;
  /** `lockup`: the product's own home, the panel's first row and the link when there is nowhere else to go. */
  home?: { href: string; name: string };
}) {
  const fetched = useSuiteAnswer(given === undefined);
  const links = (given ?? fetched.links).map((link) => ({ ...link, current: link.id === app })) as readonly SwitcherLink[];
  // The playground's landing page (`suiteHome`): a last row, never counted as an app.
  const back = given === undefined ? fetched.home : null;
  const m = useLocale().messages.rail;
  const others = links.filter((link) => !link.current);
  if (variant === "lockup") return <LockupSwitcher app={app} links={links} others={others} home={home} back={back} label={m.switchApp} here={m.youAreHere}>{children}</LockupSwitcher>;
  if (others.length === 0 && !back) return null;

  const shown = others.length > STACK_MAX ? others.slice(0, STACK_MAX - 1) : others;
  const more = others.length - shown.length;

  return (
    <Menu>
      <MenuTrigger className={variant === "chevron" ? "fx-suite-trigger fx-suite-trigger-chevron" : collapsed ? "fx-suite-trigger fx-suite-trigger-compact" : "fx-suite-trigger"} aria-label={m.switchApp} title={m.switchApp}>
        {variant === "chevron" ? (
          <ChevronIcon />
        ) : collapsed ? (
          <Head id={SUITE_FOX} />
        ) : (
          <>
            <span className="fx-suite-stack" aria-hidden="true">
              {shown.map((link) => <Head key={link.id} id={link.id} fallback={link} />)}
              {more > 0 ? <span className="fx-suite-more">+{more}</span> : null}
            </span>
            <ChevronIcon />
          </>
        )}
      </MenuTrigger>

      <MenuContent aria-label={m.switchApp} sideOffset={8} className="fx-suite-menu">
        {links.map((link) => (
          <MenuItem key={link.id} asChild>
            <a href={link.current ? "#" : link.href} className="fx-suite-row" aria-current={link.current ? "page" : undefined} onClick={link.current ? (event) => event.preventDefault() : undefined}>
              <Head id={link.id} fallback={link} large />
              <span className="fx-suite-text">
                <span className="fx-suite-name">{link.name}</span>
                <span className="fx-suite-tagline">{link.tagline}</span>
              </span>
              {link.current ? <><CheckIcon /><span className="fx-sr-only">{m.youAreHere}</span></> : null}
            </a>
          </MenuItem>
        ))}
        {back ? <BackRow back={back} rule={links.length > 0} /> : null}
      </MenuContent>
    </Menu>
  );
}

/** The row back to the playground's landing page: the suite's fox, in this tab, after a rule. */
function BackRow({ back, rule = true }: { back: SuiteHome; rule?: boolean }) {
  return (
    <>
      {rule ? <div className="fx-suite-panel-rule" role="presentation" /> : null}
      <MenuItem asChild>
        <a href={back.href} className="fx-suite-row">
          <Head id={SUITE_FOX} large />
          <span className="fx-suite-text">
            <span className="fx-suite-name">{back.name}</span>
            <span className="fx-suite-tagline">{back.tagline}</span>
          </span>
        </a>
      </MenuItem>
    </>
  );
}

/**
 * A product's head as a leading mark anywhere outside the switcher (the palette's rows from another app).
 * A render helper, not a component of its own: the head is the switcher's, drawn the same everywhere.
 */
export function suiteHead(id: string, fallback?: SwitcherLink) {
  return <Head id={id} fallback={fallback} />;
}

function Head({ id, fallback, large = false }: { id: string; fallback?: SwitcherLink; large?: boolean }) {
  const src = SUITE_HEADS[id];
  return (
    <span aria-hidden="true" className={`fx-suite-head${large ? " fx-suite-head-lg" : ""}${SELF_GROUNDED.has(id) ? " fx-suite-head-bare" : ""}`}>
      {src ? <img src={src} alt="" draggable={false} /> : fallback ? <LetterMark {...fallback} /> : null}
    </span>
  );
}

/**
 * The two letters of a link with no head (an app outside the registry), on the
 * colour it names. Half the registry's colours hold white and half hold den
 * ink, none both, so the letters take whichever reads better
 * (tests/suite-marks.test.mjs). The token's literal rides as its fallback, as in
 * bug-report.css: Pulse imports the chassis but not dist/core.css.
 * @property color - Product background colour; chooses a contrasting foreground automatically.
 * @property href - Destination carried by the link; the decorative letter mark does not navigate.
 * @property mark - Short product initials displayed inside the coloured square.
 * @property name - Product name carried by the link; not displayed by this decorative mark.
 * @property tagline - Product purpose carried by the link; not displayed by this decorative mark.
 */
export function LetterMark(link: SwitcherLink) {
  const ink = whiteReads(link.color)
    ? "var(--brand-den-surface-light, #FFFFFF)"
    : "var(--brand-den-ink-light, #221F1A)";
  return (
    <span aria-hidden="true" className="fx-suite-mark" style={{ background: link.color, color: ink }}>
      {link.mark}
    </span>
  );
}

/** White against den ink (#221F1A, luminance ~0.0144) on a `#RRGGBB` ground: `(1.05)/(L+.05)` vs `(L+.05)/(0.0644)`. */
function whiteReads(hex: string): boolean {
  const channel = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const l = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5) + 0.05;
  return 1.05 / l > l / 0.0644;
}

// Inline marks rather than an icon dependency: this package has none.
const svg = { width: 14, height: 14, viewBox: "0 0 16 16", fill: "none", "aria-hidden": true } as const;

const ChevronIcon = () => (
  <svg {...svg} className="fx-suite-chevron">
    <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const CheckIcon = () => (
  <svg {...svg} className="fx-suite-check">
    <path d="M3.5 8.5l3 3 6-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/**
 * The `lockup` variant: the whole logo area is the button, and the panel is a sidebar column that opens beside the
 * rail. Its first row is this product's home (what the logo's link used to be), then every other app with its colour,
 * name and line, each opening in a new tab. On the playground a last row leads back to its landing page, in this tab.
 * With nowhere else to go the logo is just the link home.
 */
function LockupSwitcher({ app, links, others: given, home, back, label, here, children }: {
  app: string;
  links: readonly SwitcherLink[];
  others: readonly SwitcherLink[];
  home?: { href: string; name: string };
  back: SuiteHome | null;
  label: string;
  here: string;
  children?: ReactNode;
}) {
  // Using the product counts as opening it, so what you work in most rises in every other product's panel.
  useEffect(() => recordOpen(app), [app]);
  const others = useRankedApps(given);
  if (others.length === 0 && !back) {
    return home ? <a href={home.href} className="fx-suite-lockup-link" aria-label={home.name}>{children}</a> : <>{children}</>;
  }
  const current = links.find((link) => link.current);
  return (
    <Menu>
      <MenuTrigger className="fx-suite-trigger fx-suite-trigger-lockup" aria-label={home ? `${home.name}, ${label}` : label} title={label}>
        <span className="fx-suite-lockup-art">{children}</span>
        <ChevronIcon />
      </MenuTrigger>
      <MenuContent side="right" align="start" sideOffset={14} aria-label={label} className="fx-suite-menu fx-suite-panel">
        <div className="fx-suite-panel-head">
          <span>Foxden apps</span>
          <span className="fx-suite-panel-count">{links.length}</span>
        </div>
        {home && current ? (
          <MenuItem asChild>
            <a href={home.href} className="fx-suite-row" aria-current="page" style={{ ["--row" as string]: current.color }}>
              <Head id={current.id} fallback={current} large />
              <span className="fx-suite-text">
                <span className="fx-suite-name">{current.name}</span>
                <span className="fx-suite-tagline">{current.tagline}</span>
              </span>
              <span className="fx-suite-here">{here}</span>
            </a>
          </MenuItem>
        ) : null}
        <div className="fx-suite-panel-rule" role="presentation" />
        {others.map((link) => (
          <MenuItem key={link.id} asChild>
            <a href={link.href} target="_blank" rel="noopener noreferrer" className="fx-suite-row" style={{ ["--row" as string]: link.color }} onClick={() => recordOpen(link.id)}>
              <Head id={link.id} fallback={link} large />
              <span className="fx-suite-text">
                <span className="fx-suite-name">{link.name}</span>
                <span className="fx-suite-tagline">{link.tagline}</span>
              </span>
              <OutIcon />
              <span className="fx-sr-only"> (opens in a new tab)</span>
            </a>
          </MenuItem>
        ))}
        {back ? <BackRow back={back} rule={others.length > 0} /> : null}
        <p className="fx-suite-panel-foot">Most used first. Other apps open in a new tab.</p>
      </MenuContent>
    </Menu>
  );
}

const OutIcon = () => (
  <svg {...svg} className="fx-suite-out">
    <path d="M5.5 10.5l5-5M6 5.5h4.5V10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
