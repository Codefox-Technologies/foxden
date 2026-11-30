"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { buttonClass } from "./controls";
import { docsHref, PUBLIC_DOCS } from "./den-v9";
import { goCaps, onPaletteOpened } from "./keys";
import { trickScore } from "./fox-game";
import { useLocale } from "./locale";
import { Popover, PopoverContent, PopoverTrigger, Tooltip } from "./Popover";
import { capsOf, type ShortcutRow, type ShortcutSection } from "./shortcuts";
import { safeLocal } from "./storage";

/**
 * Help (den canon v9, 7.8): the "?" in every top bar, and the `?` key, open
 * one popover anchored to the button: what this page shows (written only
 * from what it shows), the shortcut sheet with the g keys read off the rail,
 * and the docs: the install's own docs site, or the public docs
 * (https://docs.codefox.ai) when it sets none.
 *
 * The sheet is `shortcuts.ts`' sections, so it cannot drift from the keys:
 * pass `[everywhere(goToLetters(railItems), { mac })]` plus the product's
 * own. The `g` jumps are drawn apart under "Go to", each page with its whole
 * chord ("G then H"), the caps the rail lights and its tooltip names.
 *
 * The `?` key: mount `SuiteKeys` with `onHelp={() => setOpen(true)}` and
 * pass the same `open`/`onOpenChange` here, so the key and the button open
 * the same popover. `docs` unset or null opens the public docs; `false`
 * draws no docs line (an internal tool, a shared playground).
 *
 * Help also keeps the fox's score: on a browser where somebody has found one
 * of its eight tricks (fox-game.ts), the footer ends in eight tiny paw marks,
 * the found ones filled, "Fox tricks: 3 of 8" on hover. Nobody else sees it.
 */

const HelpIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="9" />
    <path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01" />
  </svg>
);

/** One paw: a pad and four toes, filled once its trick is found. */
const Paw = ({ found }: { found: boolean }) => (
  <svg width={11} height={11} viewBox="0 0 12 12" fill={found ? "currentColor" : "none"} stroke="currentColor" strokeWidth={found ? 0 : 0.9}>
    <ellipse cx="6" cy="8.2" rx="2.9" ry="2.3" />
    <circle cx="2.4" cy="5.2" r="1.15" />
    <circle cx="4.6" cy="2.9" r="1.15" />
    <circle cx="7.4" cy="2.9" r="1.15" />
    <circle cx="9.6" cy="5.2" r="1.15" />
  </svg>
);

/** The score, read from this browser's storage each time Help opens (the
 *  popover mounts its content on open), so a trick found a minute ago counts. */
function TrickScore() {
  const words = useLocale().messages.fox;
  const [score, setScore] = useState<ReturnType<typeof trickScore>>(null);
  useEffect(() => setScore(trickScore(safeLocal, words)), [words]);
  if (!score) return null;
  return (
    <Tooltip content={score.label} side="top" align="end">
      <span aria-hidden="true" data-fox-score="" style={{ display: "flex", gap: 3, width: "fit-content", margin: "10px 6px 0 auto", color: "var(--fx-muted)" }}>
        {score.found.map((found, i) => (
          <Paw key={i} found={found} />
        ))}
      </span>
    </Tooltip>
  );
}

const isGoTo = (row: ShortcutRow) => !!row.sequence && row.keys[0] === "g" && row.keys.length === 2 && typeof row.keys[1] === "string";

/**
 * A row's keys: "or" between alternatives, "then" between steps, and a
 * combination's caps side by side with no word between them, so Ctrl Shift ↑
 * reads as one press. The combination's wrapper is a span, not the nested
 * `<kbd>` HTML suggests: a cap's `font: inherit` would take the browser's
 * monospace from an outer `<kbd>`.
 */
function Keys({ row }: { row: ShortcutRow }) {
  const m = useLocale().messages.palette;
  return (
    <dd>
      {row.keys.map((key, i) => (
        <span key={`${capsOf(key).join("+")}-${i}`}>
          {i > 0 && <span>{`${row.sequence ? m.then : m.or} `}</span>}
          {typeof key === "string" ? (
            <kbd className="fx-kbd">{key}</kbd>
          ) : (
            <span>
              {key.map((cap, j) => (
                <kbd key={j} className="fx-kbd">
                  {cap}
                </kbd>
              ))}
            </span>
          )}
        </span>
      ))}
    </dd>
  );
}

/** Page help with shortcut sections and a link to the instance's docs, or the public docs when it sets none. */
export function Help({
  about,
  shortcuts,
  docs,
  noDocs: ownNoDocs,
  title,
  open,
  onOpenChange,
  className,
  row = false,
  compact = false,
  icon = false,
}: {
  /** What this page shows, in its own words; written only from what it shows. */
  about: ReactNode;
  /** Shortcut sections, including any g-key page destinations derived from the rail. */
  shortcuts: readonly ShortcutSection[];
  /** The instance's docs site (an absolute URL); unset or null, the public docs (https://docs.codefox.ai). `false` draws no docs line at all (an internal tool, or a shared playground). */
  docs?: string | null | false;
  /**
   * What Help says with no docs site, in place of the "no docs site is set" line (words for the person who
   * runs the instance): a sentence of the product's own, or `false` to say nothing (a shared, hosted instance).
   */
  noDocs?: string | false;
  /** Popover heading; defaults to Help. */
  title?: string;
  /** Controlled visibility of the help popover. */
  open?: boolean;
  /** Called with the requested popover visibility. */
  onOpenChange?: (open: boolean) => void;
  /** Additional classes on the help trigger button. */
  className?: string;
  /** Drawn as a rail-foot row, the same row as Report a bug (its mark tile, its label, its hover), not a button. */
  row?: boolean;
  /** With `row`: the collapsed rail, where the row is its mark alone and the label is its tooltip. */
  compact?: boolean;
  /** Drawn as the rail's icon control (`fx-rail-icon-btn`), the theme switcher's look, for a foot that keeps its tools in one row. */
  icon?: boolean;
}) {
  const titleId = useId();
  const href = docs === false ? null : docsHref(docs ?? PUBLIC_DOCS);
  // `docs={false}` and `noDocs={false}` mean the same thing: no docs line at all.
  const noDocs = docs === false ? false : ownNoDocs;
  // Controlled or not, Help closes when ⌘K opens the palette (or the sheet) over it: the palette took the keyboard,
  // and a popover left open underneath came back the moment the palette closed (Culpeo and Cape).
  const [own, setOwn] = useState(false);
  const shown = open ?? own;
  const change = (next: boolean) => {
    setOwn(next);
    onOpenChange?.(next);
  };
  useEffect(() => (shown ? onPaletteOpened(() => change(false)) : undefined));
  const m = useLocale().messages.palette;
  // A g-letter row reads "Go to <page>"; the jump list draws the page alone,
  // whatever the words around it are in this language.
  const [before = "", after = ""] = m.goTo("\u0000").split("\u0000");
  const page = (label: string) => label.startsWith(before) && label.endsWith(after) && label.length >= before.length + after.length ? label.slice(before.length, label.length - after.length) : label;
  return (
    <Popover open={shown} onOpenChange={change}>
      {row ? (
        // The row look is css/bug-report.css's `.fxbug-trigger`, which every den product loads for Report a bug,
        // so the two rows in the rail's foot are one design.
        <PopoverTrigger
          className={`fxbug fxbug-trigger fx-help-row${className ? ` ${className}` : ""}`}
          data-fxbug-compact={compact ? "true" : undefined}
          title={compact ? m.help : undefined}
          aria-keyshortcuts="?"
        >
          <span className="fxbug-trigger-mark">
            <span className="fxbug-trigger-icon" style={{ display: "flex" }}>
              <HelpIcon size={14} />
            </span>
          </span>
          <span className="fxbug-trigger-label">{m.help}</span>
        </PopoverTrigger>
      ) : icon ? (
        <PopoverTrigger className={`fx-rail-icon-btn${className ? ` ${className}` : ""}`} aria-label={m.help} title={m.help} aria-keyshortcuts="?">
          <HelpIcon size={16} />
        </PopoverTrigger>
      ) : (
        <PopoverTrigger className={buttonClass({ variant: "ghost", size: "sm", className })} aria-keyshortcuts="?">
          <HelpIcon />
          {m.help}
        </PopoverTrigger>
      )}
      <PopoverContent className="fx-help" side={row ? "right" : "bottom"} align="end" aria-labelledby={titleId}>
        <div className="fx-help-head">
          <h2 id={titleId} tabIndex={-1} data-autofocus="">
            {title ?? m.help}
          </h2>
        </div>
        <div className="fx-help-page">{about}</div>
        {shortcuts.map((section) => {
          const rows = section.rows.filter((row) => !isGoTo(row));
          const jumps = section.rows.filter(isGoTo);
          return (
            <section key={section.title} className="fx-help-section" aria-label={section.title}>
              <h3>{section.title === m.everywhere ? m.shortcuts : section.title}</h3>
              {rows.length > 0 && (
                <dl className="fx-help-keys">
                  {rows.map((row) => (
                    <div key={row.label}>
                      <dt>{row.label}</dt>
                      <Keys row={row} />
                    </div>
                  ))}
                </dl>
              )}
              {jumps.length > 0 && (
                <>
                  <h3 className="fx-help-go">{m.goToHeading}</h3>
                  <dl className="fx-help-keys">
                    {jumps.map((row) => (
                      <div key={row.label}>
                        <dt>{page(row.label)}</dt>
                        <Keys row={{ ...row, keys: goCaps(row.keys[1] as string) }} />
                      </div>
                    ))}
                  </dl>
                </>
              )}
            </section>
          );
        })}
        {(href || noDocs !== false) && (
          <p className="fx-help-docs">
            {href ? (
              <a href={href} target="_blank" rel="noreferrer">
                {m.readDocs}
              </a>
            ) : (
              (noDocs ?? m.noDocs)
            )}
          </p>
        )}
        <TrickScore />
      </PopoverContent>
    </Popover>
  );
}
