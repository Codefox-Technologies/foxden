"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { Dialog, DialogClose, DialogContent, useDialogClose } from "./Dialog";
import { Highlight } from "./Highlight";
import { foxHello } from "./fox-eggs";
import { claimPaletteHint, isFoxWord } from "./fox-game";
import { secretLabel } from "./fox-run";
import { FoxRun, foxMark } from "./FoxRun";
import {
  goStep,
  goToLetters,
  isHelpKey,
  isMac,
  isPaletteChord,
  isSearchKey,
  KEY_GAP_MS,
  modalOpen,
  onOpenPalette,
  paletteOpened,
  openPalette,
  toggleSidebar,
  type GoMode,
} from "./keys";
import { readingDirection, useLocale } from "./locale";
import { logicalKey } from "./locale-defaults";
import { getNotificationCommands, subscribeNotificationCommands } from "./notification-commands";
import { rove } from "./overlay";
import { capsOf, chordLabel, everywhere, inThePalette, type ShortcutSection } from "./shortcuts";
import { safeLocal } from "./storage";
import { errorMessage } from "./toast-store";
import { useKeydown } from "./use-keydown";
import type { AppId } from "../../shared/src/contracts/events";
import type { SuiteLink } from "../../shared/src/apps/registry";
import { SUITE_CONNECTIONS_PATH, suiteConnectionsUrl } from "../../shared/src/mcp/connect";
import { suiteHead, useSuiteLinks } from "./AppSwitcher";
import { SUITE_PAGES } from "../../shared/src/apps/pages";
import { smartPalette } from "./PaletteSmart";
import { askView } from "./PaletteAsk";
import { asksFirst, recallAsking, type AskAgent } from "./palette-ask";
import { poolRows, rankPalette, type RankedSection } from "./palette-rank.ts";

/**
 * ⌘K, `?`, `g`+letter and `/`: the suite's command palette, its shortcut
 * sheet and the keys that open them, mounted once per shell as `<SuiteKeys>`.
 * Communications' palette is the base; Pulse's gave nested panels, ⌘↵ for a
 * new tab and `exact` refs. A product supplies data only: destinations (the
 * Pages group, the `g` letters, the sheet's "Everywhere" rows), commands, and
 * optionally async `sources` and extra sheet sections.
 *
 * A page that owns ⌘K or `/` itself (Pampas' builder quick-insert) takes the
 * key in the capture phase and calls `preventDefault()`; the palette listens
 * in the bubble phase and stands down on a handled event.
 */

export type PaletteCommand = {
  /** Stable across renders and sessions: it is what Recent remembers. */
  id: string;
  /** Section name used to organise and search this command. */
  group: string;
  /** Command name displayed and included in search. */
  label: string;
  /** Secondary text, shown dimmed and searched at a discount. */
  hint?: string;
  /** Extra words it answers to. */
  search?: readonly string[];
  /** A query equal to one of these jumps the row to the top, matched or not: a ref, a key, "mcp". */
  exact?: readonly string[];
  /** Another app's row (its page, record, action, or the app itself): listed under every row of this app's (`palette-rank.ts`). */
  elsewhere?: boolean;
  /** Decorative icon displayed before the label. */
  icon?: ReactNode;
  /** Replaces the icon (an avatar). */
  leading?: ReactNode;
  /** After the hint (a status chip). */
  trailing?: ReactNode;
  /** Shortcut chips shown on the row. */
  keys?: readonly string[];
  /** Where it goes. Enables ⌘↵ for a new tab; Enter navigates when there is no `run`. */
  href?: string;
  /** Action run on activation; takes precedence over ordinary href navigation. */
  run?: () => void;
  /** → drills into these; Enter does too when the row has nothing else to do. */
  panel?: () => PalettePanel;
  /** A line of information, not a choice: drawn quiet, skipped by Enter. A source's "could not reach" row. */
  inert?: boolean;
  /** A way on, not a result ("See all 10 pages that match"): left out of its group's count, so the count is of results. */
  uncounted?: boolean;
};

export type PalettePanel = {
  /** Stable identifier for the nested panel. */
  id: string;
  /** Panel title shown in the breadcrumb. */
  title: string;
  /** Search prompt for this panel; otherwise uses the palette prompt. */
  placeholder?: string;
  /** Commands available inside this panel. */
  commands: PaletteCommand[];
  /** Drawn in place of the search field and the list (an action's form); Escape and the back button still step out. */
  body?: () => ReactNode;
};

/** Results that need a round trip, fetched 150ms after typing stops. A source that rejects is
 *  said in the palette, `failed` and then the humanised reason, instead of reading as "Nothing matches". */
export type PaletteSource = ((
  term: string,
  signal: AbortSignal,
  /** Rows so far, before the source has finished: drawn at once, replaced by the next call or the answer. */
  emit?: (rows: PaletteCommand[]) => void,
) => Promise<PaletteCommand[]>) & {
  /** What did not happen, in the product's words ("Conversations could not be searched."); defaults to messages.palette.sourceFailed. */
  failed?: string;
};

/** Typing `prefix` first narrows to `groups`, the way Linear and VS Code do. */
export type PaletteScope = {
  /** Leading query text that activates this scope. */
  prefix: string;
  /** Scope name displayed in the palette. */
  label: string;
  /** Group names included while this scope is active. */
  groups: readonly string[];
};

export type PaletteOptions = {
  /** Local commands available in the root palette. */
  commands: PaletteCommand[];
  /** Async search providers, queried after typing stops for 150 milliseconds. */
  sources?: readonly PaletteSource[];
  /** The order sections appear in when nothing is typed. Typing re-orders by best hit. */
  groups?: readonly string[];
  /** Groups with dozens of rows, listed only once typed for (or under a scope). */
  idleHidden?: readonly string[];
  /** Rows per group when nothing is typed (default 50). */
  idleLimit?: Readonly<Record<string, number>>;
  /** Query prefixes that restrict results to named groups. */
  scopes?: readonly PaletteScope[];
  /** localStorage key for the Recent section; none, no recents. */
  recentKey?: string;
  /** Search input prompt; defaults to "Search or run a command…" (messages.palette.placeholder). */
  placeholder?: string;
  /** Performs ordinary in-app navigation to a command destination. */
  navigate: (href: string) => void;
  /** Opened already drilled into this panel (`openPalette(page)` with a page in `SuiteKeys`' `panels`). */
  initialPanel?: PalettePanel;
  /** Ask Codefox: an "Ask Codefox: <query>" row and Tab open this Culpeo agent's chat with the query; ⌘K reopens it there. `SuiteKeys` supplies the one Admin names (`PALETTE_ASK_URL`), and none while Admin names none. */
  ask?: AskAgent;
};

const ASK_ID = "codefox:ask";

function readRecent(key: string | undefined): string[] {
  if (!key) return [];
  try {
    const value: unknown = JSON.parse(safeLocal.get(key) ?? "[]");
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function remember(key: string | undefined, id: string) {
  if (key) safeLocal.set(key, JSON.stringify([id, ...readRecent(key).filter((item) => item !== id)].slice(0, 5)));
}

type Section = RankedSection<PaletteCommand>;

/** The palette's body; `SuiteKeys` puts it in a `DialogContent`, so it mounts fresh on every open. A source that fails is said in the list, in its `failed` words, never as "Nothing matches". */
export function CommandPalette({
  commands,
  sources = [],
  groups = [],
  idleHidden = [],
  idleLimit = {},
  scopes = [],
  recentKey,
  placeholder,
  navigate,
  initialPanel,
  ask,
}: PaletteOptions) {
  const { palette: m, keys, fox, errors } = useLocale().messages;
  // The Recent section is keyed by its own name, so it follows the words.
  const recentGroup = m.recent;
  const [stack, setStack] = useState<PalettePanel[]>(() => (initialPanel ? [initialPanel] : []));
  const close = useDialogClose();
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [found, setFound] = useState<PaletteCommand[]>([]);
  const [searching, setSearching] = useState(false);
  // The sources that rejected on the current term, by index, with why.
  const [failures, setFailures] = useState<{ source: number; reason: unknown }[]>([]);
  const [recent] = useState(() => readRecent(recentKey));
  // The agent replaces the list; closed on the agent earlier this page load, the palette reopens there.
  const [asking, setAsking] = useState<{ question: string } | null>(() => (ask && !initialPanel && recallAsking() ? { question: "" } : null));

  const panel = stack.at(-1);
  const scope = panel ? undefined : scopes.find((s) => query.startsWith(s.prefix));
  const term = (scope ? query.slice(scope.prefix.length) : query).trim();

  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;
  const wantsSources = !panel && !!term && sources.length > 0;
  useEffect(() => {
    setFailures([]);
    if (!wantsSources) {
      setFound([]);
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    const timer = setTimeout(() => {
      // One slot a source, so a streaming source's early rows show beside the others' last answer.
      const slots: PaletteCommand[][] = sourcesRef.current.map(() => []);
      const publish = (i: number, rows: PaletteCommand[]) => {
        if (controller.signal.aborted) return;
        slots[i] = rows;
        setFound(slots.flat());
      };
      void Promise.allSettled(
        sourcesRef.current.map((source, i) =>
          source(term, controller.signal, (rows) => publish(i, rows)).then(
            (rows) => publish(i, rows),
            (reason) => {
              if (controller.signal.aborted) return;
              publish(i, []);
              setFailures((now) => [...now.filter((f) => f.source !== i), { source: i, reason }]);
            },
          ),
        ),
      ).then(() => {
        if (!controller.signal.aborted) setSearching(false);
      });
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [wantsSources, term]);

  const sections = useMemo((): Section[] => {
    if (panel) return term ? rankPalette(panel.commands, term) : [{ group: panel.title, commands: panel.commands }];
    // This app's commands, then its own sources, then the suite's answer (`SuiteKeys` puts it last).
    const base = typeof window === "undefined" ? undefined : window.location.href;
    const pool = poolRows(commands, found, base).filter((command) => !scope || scope.groups.includes(command.group));
    if (term) {
      const ranked = rankPalette(pool, term);
      if (!ask || scope) return ranked;
      // Always offered; first when it reads as a question.
      const row: Section = { group: m.askGroup, commands: [{ id: ASK_ID, group: m.askGroup, label: m.askRow(term), hint: m.askRowHint, keys: ["Tab"] }] };
      return asksFirst(term) ? [row, ...ranked] : [...ranked, row];
    }
    // Idle: what was used last, then every group in the order given.
    const byId = new Map(pool.map((command) => [command.id, command]));
    const recents = scope ? [] : recent.flatMap((id) => byId.get(id) ?? []).slice(0, 4);
    const shown = new Set(recents.map((command) => command.id));
    const order = [...new Set([recentGroup, ...groups, ...pool.map((command) => command.group)])];
    return order
      .map((group) => ({
        group,
        commands:
          group === recentGroup
            ? recents
            : scope || !idleHidden.includes(group)
              ? pool
                  .filter((command) => command.group === group && !shown.has(command.id))
                  .slice(0, scope ? 50 : (idleLimit[group] ?? 50))
              : [],
      }))
      .filter((section) => section.commands.length);
  }, [panel, term, commands, found, scope, recent, groups, idleHidden, idleLimit, recentGroup, ask, m]);

  const results = sections.flatMap((section) => section.commands);
  const index = Math.min(active, Math.max(0, results.length - 1));
  // Searching for the fox's code finds nothing, and the first time ever it
  // says where to type it instead (fox-game.ts). Claimed before paint, so the
  // ordinary line never flashes first.
  const [foxHint, setFoxHint] = useState(false);
  const foxSearch = !searching && results.length === 0 && isFoxWord(term);
  useLayoutEffect(() => {
    if (foxSearch && !foxHint && claimPaletteHint(safeLocal)) setFoxHint(true);
  }, [foxSearch, foxHint]);
  const current = results[index];
  const optionId = (at: number) => `${listId}-option-${at}`;

  useEffect(() => {
    document.getElementById(optionId(index))?.scrollIntoView?.({ block: "nearest" });
  });

  const push = (next: PalettePanel) => {
    setStack((previous) => [...previous, next]);
    setQuery("");
    setActive(0);
    input.current?.focus();
  };
  const pop = () => {
    setStack((previous) => previous.slice(0, -1));
    setQuery("");
    setActive(0);
  };

  function choose(command: PaletteCommand | undefined, newTab = false) {
    if (!command || command.inert) return;
    if (command.id === ASK_ID) {
      setAsking({ question: term });
      return;
    }
    if (newTab && command.href) {
      remember(recentKey, command.id);
      close();
      window.open(command.href, "_blank", "noopener");
      return;
    }
    if (!command.run && !command.href) {
      if (command.panel) push(command.panel());
      return;
    }
    remember(recentKey, command.id);
    close();
    // After the palette has closed and handed focus back, so a command that
    // opens another dialog returns focus to the same place.
    requestAnimationFrame(() => (command.run ? command.run() : navigate(command.href!)));
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    const move = (to: number | null) => {
      event.preventDefault();
      if (to !== null && results.length) setActive(to);
    };
    const atEnd = event.currentTarget.selectionStart === event.currentTarget.value.length;
    // Into a panel and back out read as the row does: mirrored under rtl, where the caret's end is on the left.
    const arrow = logicalKey(event.key, readingDirection(event.currentTarget));
    const emacs = event.ctrlKey && event.key === "n" ? "ArrowDown" : event.ctrlKey && event.key === "p" ? "ArrowUp" : null;
    if (emacs || event.key === "ArrowDown" || event.key === "ArrowUp") move(rove(emacs ?? event.key, results.length, index));
    else if (event.key === "PageDown") move(Math.min(results.length - 1, index + 8));
    else if (event.key === "PageUp") move(Math.max(0, index - 8));
    else if (event.key === "Tab" && !event.shiftKey && ask && !panel) {
      // Any query asks the agent instead; Tab leaves the field nowhere else in a palette.
      event.preventDefault();
      setAsking({ question: term });
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(current, event.metaKey || event.ctrlKey);
    } else if (arrow === "ArrowRight" && atEnd && current?.panel) {
      event.preventDefault();
      push(current.panel());
    } else if ((event.key === "Backspace" || arrow === "ArrowLeft") && !query && stack.length) {
      event.preventDefault();
      pop();
    } else if (event.key === "Backspace" && !query) {
      close();
    }
  }

  if (asking && ask) {
    return askView({
      agent: ask,
      question: asking.question,
      onExit: () => {
        setAsking(null);
        requestAnimationFrame(() => input.current?.focus());
      },
    });
  }

  let at = -1;
  return (
    <>
      <div
        className="fx-palette-search"
        onKeyDown={(event) => {
          // Esc inside a panel steps back out; a handled keydown keeps the dialog open.
          if (event.key !== "Escape" || !stack.length) return;
          event.preventDefault();
          pop();
        }}
      >
        {panel ? (
          <button type="button" className="fx-palette-back" onClick={pop} aria-label={m.backFrom(panel.title)}>
            <Chevron back />
            <span>{panel.title}</span>
          </button>
        ) : (
          <SearchIcon />
        )}
        {scope && <span className="fx-palette-scope">{scope.label}</span>}
        {panel?.body ? <span className="fx-palette-spacer" /> : (
        <input
          ref={input}
          className="fx-input"
          role="combobox"
          aria-label={m.searchLabel}
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={results.length ? optionId(index) : undefined}
          placeholder={panel?.placeholder ?? placeholder ?? m.placeholder}
          data-autofocus=""
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
        )}
        <kbd className="fx-palette-key">{m.escKey}</kbd>
      </div>
      {panel?.body ? (
        <div
          className="fx-palette-results"
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            pop();
          }}
        >
          {panel.body()}
        </div>
      ) : (
      <div className="fx-palette-results" id={listId} role="listbox" aria-label={m.results}>
        {failures.map(({ source, reason }) => (
          <p key={source} className="fx-palette-failed" role="alert">
            {sourcesRef.current[source]?.failed ?? m.sourceFailed} {errorMessage(reason, errors)}
          </p>
        ))}
        {results.length === 0 && (searching || !failures.length) && (
          <p className="fx-palette-empty" role="status">
            {searching ? m.searching : foxHint && foxSearch ? fox.paletteHint(secretLabel()) : term ? m.noMatches(term) : m.nothingToShow}
          </p>
        )}
        {sections.map(({ group, commands: rows }) => (
          <div key={group} role="group" aria-label={group}>
            <p className="fx-palette-group" aria-hidden="true">
              <span>{group}</span>
              <span>{rows.filter((r) => !r.uncounted).length || null}</span>
            </p>
            {rows.map((command) => {
              const position = ++at;
              const on = position === index;
              return (
                <div
                  key={`${group}:${command.id}`}
                  id={optionId(position)}
                  role="option"
                  aria-selected={on}
                  className={`fx-palette-option${on ? " is-active" : ""}${command.inert ? " is-notice" : ""}`}
                  onMouseMove={() => !on && setActive(position)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => choose(command, event.metaKey || event.ctrlKey)}
                >
                  {command.leading ??
                    (command.icon && (
                      <span className="fx-palette-icon" aria-hidden="true">
                        {command.icon}
                      </span>
                    ))}
                  <span className="fx-palette-label">
                    <Highlight text={command.label} query={term} />
                  </span>
                  <small>{command.hint}</small>
                  {command.trailing}
                  {!!command.keys?.length && (
                    <span className="fx-palette-keys" aria-hidden="true">
                      {command.keys.map((key) => (
                        <kbd key={key} className="fx-palette-key">
                          {key}
                        </kbd>
                      ))}
                    </span>
                  )}
                  {command.inert ? null : command.panel ? <Chevron /> : <EnterIcon />}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      )}
      <footer className="fx-palette-footer" aria-hidden="true">
        <span>
          <kbd className="fx-palette-key">↑</kbd>
          <kbd className="fx-palette-key">↓</kbd> {m.footerMove}
        </span>
        <span>
          <kbd className="fx-palette-key">↵</kbd> {m.footerChoose}
        </span>
        {current?.href && (
          <span>
            <kbd className="fx-palette-key">{isMac() ? "⌘↵" : `${keys.ctrl} ↵`}</kbd> {m.footerNewTab}
          </span>
        )}
        {current?.panel && (
          <span>
            <kbd className="fx-palette-key">→</kbd> {m.footerMore}
          </span>
        )}
        {ask && !panel && (
          <span>
            <kbd className="fx-palette-key">Tab</kbd> {m.footerAsk}
          </span>
        )}
        {stack.length > 0 ? (
          <span className="fx-palette-footer-end">
            <kbd className="fx-palette-key">⌫</kbd> {m.footerBack}
          </span>
        ) : (
          scopes.length > 0 && (
            <span className="fx-palette-footer-end">
              {scopes.map((s) => (
                <span key={s.prefix}>
                  <kbd className="fx-palette-key">{s.prefix}</kbd> {s.label.toLowerCase()}
                </span>
              ))}
            </span>
          )
        )}
      </footer>
    </>
  );
}

/** Displays the suite keyboard grammar alongside product-specific shortcut sections. */
export function ShortcutSheet({ sections }: {
  /** Shortcut sections displayed in the supplied order. */
  sections: readonly ShortcutSection[];
}) {
  const titleId = useId();
  const m = useLocale().messages.palette;
  return (
    <DialogContent className="fx-shortcuts" aria-labelledby={titleId}>
      <header>
        <h2 id={titleId}>{m.keyboardShortcuts}</h2>
        <DialogClose className="fx-btn fx-btn-ghost" data-autofocus="">
          {m.close}
        </DialogClose>
      </header>
      {sections.map((section) => (
        <section key={section.title}>
          <h3 className="fx-palette-group">
            <span>{section.title}</span>
          </h3>
          <dl>
            {section.rows.map((row) => (
              <div key={row.label}>
                <dt>{row.label}</dt>
                <dd>
                  {row.keys.map((key, i) => (
                    <span key={capsOf(key).join("+")} className="fx-shortcuts-keys">
                      {i > 0 && <span className="fx-hint">{row.sequence ? m.then : m.or}</span>}
                      {typeof key === "string" ? (
                        <kbd className="fx-palette-key">{key}</kbd>
                      ) : (
                        // A combination: its caps side by side, as a palette row draws its keys, with no word between.
                        <span className="fx-palette-keys">
                          {key.map((cap, j) => (
                            <kbd key={j} className="fx-palette-key">
                              {cap}
                            </kbd>
                          ))}
                        </span>
                      )}
                    </span>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      <p className="fx-hint">{m.singleKeys}</p>
    </DialogContent>
  );
}

export type Destination = {
  /** Page name used in navigation commands and shortcut descriptions. */
  label: string;
  /** Page destination URL. */
  href: string;
  /** Claims a `g` letter; otherwise `goToLetters` picks the first free one; `false` takes none. */
  key?: string | false;
  /** Decorative page icon in the palette. */
  icon?: ReactNode;
  /** Whether this is the current page; retained with the destination data. */
  active?: boolean;
  /** Additional terms matched when searching for this page. */
  search?: readonly string[];
};

const NO_PAGES: readonly string[] = [];

/**
 * The suite's global keys and the two dialogs they open. Mount it once per
 * shell. `destinations` are the rail's; `shortcuts` are the product's own
 * sheet sections, listed between "Everywhere" and "In the palette". While a
 * `NotificationBell` is mounted (it registers in `notification-commands.ts`),
 * General also offers Notifications, Notification settings and, with anything
 * unread, Mark all notifications as read: the product passes nothing for them.
 */
export function SuiteKeys({
  destinations,
  commands = [],
  shortcuts = [],
  searchRef,
  sidebar = true,
  groups = [],
  panels = {},
  onHelp,
  app,
  suite,
  hidePages = NO_PAGES,
  ...palette
}: Omit<PaletteOptions, "commands" | "initialPanel"> & {
  /** Shell pages used for palette rows, g-letter navigation and shortcut help. */
  destinations: readonly Destination[];
  /** Additional root palette commands; defaults to an empty array. */
  commands?: PaletteCommand[];
  /** Additional shortcut-sheet sections; defaults to an empty array. */
  shortcuts?: readonly ShortcutSection[];
  /** What `/` focuses; otherwise the first `[data-fx-search]`, otherwise the palette. */
  searchRef?: RefObject<HTMLElement | null>;
  /** Offer "Collapse or expand the sidebar" (false where there is no rail). */
  sidebar?: boolean;
  /** Pages `openPalette(page)` can open the palette on, drilled in (Pulse's `c` → "New item in…"). */
  panels?: Readonly<Record<string, () => PalettePanel>>;
  /**
   * Where the product draws the v9 Help popover (`react/Help.tsx`), `?` opens
   * it instead of the shortcut sheet; the sheet is still the palette's
   * "Keyboard shortcuts". Unset, `?` opens the sheet as before.
   */
  onHelp?: () => void;
  /**
   * This product's id. Once per page load the fox writes one line to the
   * console: itself and "Built by Codefox". A product's MCP server is no longer
   * named there (the suite's one MCP is the codefox gateway).
   */
  app?: AppId;
  /**
   * The suite's apps, as the app switcher draws them (`suiteLinks`). Every other app becomes a row
   * in Apps, and Admin's connections page (the suite's one MCP page) a row of its own. Omitted, the
   * palette reads the product's own `/api/suite-links`, the same fetch the switcher makes; pass it
   * only where that route is on another origin (Pulse's web app).
   */
  suite?: readonly SuiteLink[];
  /** Paths of this app's own pages (`SUITE_PAGES`) the palette leaves out, such as a page that cannot work yet. */
  hidePages?: readonly string[];
}) {
  const [open, setOpen] = useState<"palette" | "sheet" | null>(null);
  const fetchedSuite = useSuiteLinks(suite === undefined);
  const suiteLinks = suite ?? fetchedSuite;
  const messages = useLocale().messages;
  const m = messages.palette;
  // Admin's origin, from the same rows the switcher draws: with none, the palette is the one it always was.
  // The current app being Admin means the page's own origin (""), unless the row names one.
  const adminLink = suiteLinks.find((link) => link.id === "management" && (link.href || (app ? link.id === app : link.current)));
  const adminOrigin = adminLink ? adminLink.href : null;
  const currentApp = app ?? suiteLinks.find((link) => link.current)?.id ?? null;
  const smart = useMemo(
    () => (adminOrigin === null ? null : smartPalette(adminOrigin, m, { current: currentApp, links: suiteLinks, navigate: palette.navigate })),
    // `palette.navigate` is a fresh closure each render in most products; the router it wraps is not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [adminOrigin, m, currentApp, suiteLinks],
  );
  // Ask Codefox: only the agent Admin names (its PALETTE_ASK_URL). None by default, so a fresh install's palette
  // draws no Ask row and sends what a person types nowhere (README "What an install sends out").
  const [askAgent, setAskAgent] = useState<AskAgent | null>(null);
  // Opening the palette lists every app's tools into Admin's cache, so the first keystroke is fast.
  useEffect(() => {
    if (open === "palette") smart?.warm(setAskAgent);
  }, [open, smart]);
  // Help (and anything else floating) closes when the palette or the sheet opens over it.
  useEffect(() => {
    if (open) paletteOpened();
  }, [open]);
  useEffect(() => {
    const line = foxHello({ fox: foxMark() });
    if (line) console.log(...line);
    // Once per page load, whatever the props do after.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [page, setPage] = useState<string>("root");
  const letters = useMemo(() => goToLetters(destinations), [destinations]);
  // The bell's commands, wherever the product mounted it (notification-commands.ts): none until a bell registers.
  const bell = useSyncExternalStore(subscribeNotificationCommands, getNotificationCommands, () => null);
  useEffect(
    () =>
      onOpenPalette((next) => {
        setPage(next);
        setOpen(next === "shortcuts" ? "sheet" : "palette");
      }),
    [],
  );

  // "Go to" mode (keys.ts goStep): `g` arms it for KEY_GAP_MS, and while it
  // is armed the document carries `data-fx-go`, which lights the v9 rail's
  // letters, and the "Go to…" hint is drawn; a letter, Escape or the gap ends
  // it. Capture phase, so a `g` jump is seen before any page's own handler:
  // `g k` goes to Knowledge and never reaches the inbox's "previous".
  const mode = useRef<GoMode>(null);
  const [going, setGoing] = useState(false);
  const goTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const enterGo = (next: GoMode) => {
    mode.current = next;
    clearTimeout(goTimer.current);
    if (next) goTimer.current = setTimeout(() => enterGo(null), KEY_GAP_MS);
    setGoing(!!next);
  };
  useEffect(() => {
    if (!going) return;
    const root = document.documentElement;
    root.setAttribute("data-fx-go", "");
    return () => root.removeAttribute("data-fx-go");
  }, [going]);
  useEffect(() => () => clearTimeout(goTimer.current), []);
  useKeydown(
    (event) => {
      const table = Object.fromEntries([...letters].map(([letter, d]) => [letter, d.href]));
      const step = goStep(mode.current, event, table, { now: Date.now(), modal: modalOpen() });
      if (step.mode !== mode.current) enterGo(step.mode);
      if (!step.handled) return;
      event.preventDefault();
      event.stopPropagation();
      if (step.to && !destinations.find((d) => d.href === step.to)?.active) palette.navigate(step.to);
    },
    { capture: true, inModal: true },
  );

  // Bubble phase, so a page that claimed ⌘K or `/` (with preventDefault) keeps it.
  useKeydown(
    (event) => {
      if (isPaletteChord(event, isMac())) {
        // The palette and the sheet swap for each other; any other dialog
        // (a confirmation, the bug report) keeps the keyboard.
        if (event.defaultPrevented || (modalOpen() && !open)) return;
        event.preventDefault();
        setPage("root");
        setOpen(open === "palette" ? null : "palette");
        return;
      }
      if (event.repeat || modalOpen()) return;
      if (isHelpKey(event)) {
        event.preventDefault();
        if (onHelp) onHelp();
        else setOpen("sheet");
      } else if (isSearchKey(event)) {
        event.preventDefault();
        const field = searchRef?.current ?? document.querySelector<HTMLElement>("[data-fx-search]");
        if (field) field.focus();
        else {
          setPage("root");
          setOpen("palette");
        }
      }
    },
    { inModal: true },
  );

  const all = useMemo<PaletteCommand[]>(() => {
    const letterOf = new Map([...letters].map(([letter, d]) => [d, letter]));
    const isCurrent = (link: SuiteLink) => (app ? link.id === app : link.current);
    // Another app is another origin: a full page load, never the product's router. ⌘↵ still opens a tab.
    const leave = (href: string) => () => window.location.assign(href);
    const apps = suiteLinks
      .filter((link) => link.href && !isCurrent(link))
      .map((link) => ({
        id: `app:${link.id}`,
        group: m.apps,
        label: link.name,
        hint: link.tagline,
        search: [m.appSearch, link.id, link.mark],
        exact: [link.name],
        elsewhere: true,
        leading: suiteHead(link.id, link),
        href: link.href,
        run: leave(link.href),
      }));
    // Every other app's pages (`SUITE_PAGES`, the deep ones too), so one palette reaches everything; listed once
    // typed for, and always under this app's own rows.
    const elsewhere = suiteLinks
      .filter((link) => link.href && !isCurrent(link))
      .flatMap((link) =>
        (SUITE_PAGES[link.id] ?? []).map((page) => ({
          id: `suitepage:${link.id}:${page.path}`,
          group: m.otherAppPages,
          label: page.label,
          hint: page.section ? `${link.name} · ${page.section}` : link.name,
          search: [link.name, link.id, ...(page.section ? [page.section] : []), ...(page.search ?? [])],
          elsewhere: true,
          leading: suiteHead(link.id, link),
          href: `${link.href.replace(/\/+$/, "")}${page.path}`,
          run: leave(`${link.href.replace(/\/+$/, "")}${page.path}`),
        })),
      );
    // This app's own pages that its rail does not list (a settings tab, an import, a "new" page), opened by its
    // router; listed once typed for, like the other apps' pages.
    const railed = new Set([...destinations, ...commands].flatMap((row) => (row.href ? [row.href.replace(/^https?:\/\/[^/]+/, "")] : [])));
    const deeper = (currentApp ? (SUITE_PAGES[currentApp] ?? []) : [])
      .filter((page) => !railed.has(page.path) && !hidePages.includes(page.path))
      .map((page) => ({
        id: `suitepage:${currentApp}:${page.path}`,
        group: m.morePages,
        label: page.label,
        hint: page.section,
        search: [...(page.section ? [page.section] : []), ...(page.search ?? [])],
        href: page.path,
      }));
    const admin = suiteLinks.find((link) => link.id === "management" && (link.href || isCurrent(link)));
    const connect = admin
      ? [
          {
            id: "suite:connections",
            group: m.apps,
            label: m.connectAssistant,
            hint: m.connectAssistantHint,
            search: [m.connectAssistantSearch],
            // The suite's one MCP page: "mcp" finds it from every app, first, signed in or not.
            exact: ["mcp", "connections"],
            ...(isCurrent(admin)
              ? { href: SUITE_CONNECTIONS_PATH }
              : { href: suiteConnectionsUrl(admin.href), run: leave(suiteConnectionsUrl(admin.href)) }),
          },
        ]
      : [];
    return [
      ...commands,
      ...destinations.map((d) => {
        const letter = letterOf.get(d);
        return {
          id: `page:${d.href}`,
          group: m.pages,
          label: d.label,
          hint: d.active ? m.currentPage : undefined,
          icon: d.icon,
          keys: letter ? ["g", letter] : undefined,
          search: [m.pageSearch, ...(d.search ?? [])],
          href: d.href,
        };
      }),
      {
        id: "general:shortcuts",
        group: m.general,
        label: m.keyboardShortcuts,
        icon: <KeyboardIcon />,
        keys: ["?"],
        search: [m.shortcutsSearch],
        run: () => setOpen("sheet"),
      },
      ...(sidebar
        ? [
            {
              id: "general:sidebar",
              group: m.general,
              label: m.toggleSidebar,
              icon: <SidebarIcon />,
              keys: ["["],
              search: [m.sidebarSearch],
              run: toggleSidebar,
            },
          ]
        : []),
      ...(bell
        ? [
            {
              id: "general:notifications",
              group: m.general,
              label: m.notifications,
              hint: bell.unread > 0 ? m.notificationsUnread(bell.unread) : undefined,
              icon: <BellGlyph />,
              search: [m.notificationsSearch],
              run: bell.open,
            },
            ...(bell.openSettings
              ? [
                  {
                    id: "general:notification-settings",
                    group: m.general,
                    label: m.notificationSettings,
                    icon: <SlidersGlyph />,
                    search: [m.notificationSettingsSearch],
                    run: bell.openSettings,
                  },
                ]
              : []),
            ...(bell.unread > 0
              ? [
                  {
                    id: "general:notifications-read",
                    group: m.general,
                    label: m.markAllNotificationsRead,
                    icon: <CheckAllGlyph />,
                    search: [m.markAllNotificationsReadSearch],
                    run: bell.markAllRead,
                  },
                ]
              : []),
          ]
        : []),
      ...deeper,
      ...apps,
      ...connect,
      ...elsewhere,
    ];
  }, [commands, destinations, letters, sidebar, m, suiteLinks, app, currentApp, bell, hidePages]);

  const close = () => setOpen(null);
  const mac = isMac();
  return (
    <>
      <Dialog open={open === "palette"} onClose={close}>
        <DialogContent className="fx-palette" aria-label={m.commandPalette}>
          <CommandPalette
            {...palette}
            sources={smart ? [...(palette.sources ?? []), ...smart.sources] : palette.sources}
            ask={askAgent ?? undefined}
            commands={all}
            groups={[...groups, m.pages, m.apps, m.general]}
            idleHidden={[...(palette.idleHidden ?? []), m.morePages, m.otherAppPages]}
            initialPanel={panels[page]?.()}
          />
        </DialogContent>
      </Dialog>
      <Dialog open={open === "sheet"} onClose={close}>
        <ShortcutSheet sections={[everywhere(letters, { mac, sidebar }, messages), ...shortcuts, inThePalette(mac, messages)]} />
      </Dialog>
      <FoxRun />
      {going && document.documentElement.dataset.den === "v9" && (
        // A v9 look (den-v9.css): a product not on v9 keeps go mode's keys
        // and draws nothing new.
        <div className="fx-go-hint" role="status">
          <kbd className="fx-kbd">G</kbd>
          <span>{m.goMode}</span>
        </div>
      )}
    </>
  );
}

/** The visible way in, for everybody who has never pressed ⌘K. `compact` is the icon alone (a collapsed rail). */
export function PaletteTrigger({
  label: suppliedLabel,
  compact = false,
  className = "",
}: {
  /** Button label; defaults to "Search…". */
  label?: string;
  /** Hides the text and shortcut cap for a collapsed rail; defaults to false. */
  compact?: boolean;
  /** Additional CSS classes joined to the component classes. */
  className?: string;
}) {
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(isMac()), []);
  const { palette, keys } = useLocale().messages;
  const label = suppliedLabel ?? palette.search;
  return (
    <button
      type="button"
      className={`fx-palette-trigger${compact ? " is-compact" : ""} ${className}`.trim()}
      onClick={() => openPalette()}
      aria-label={compact ? label : undefined}
      aria-keyshortcuts="Meta+K Control+K"
    >
      <SearchIcon />
      {!compact && <span>{label}</span>}
      {!compact && <kbd className="fx-palette-key">{chordLabel(mac, keys)}</kbd>}
    </button>
  );
}

// Inline marks rather than an icon dependency: this package has none.
const svg = { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;
const SearchIcon = () => (
  <svg {...svg} className="fx-palette-search-icon">
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </svg>
);
const EnterIcon = () => (
  <svg {...svg} className="fx-palette-enter" width={14} height={14}>
    <path d="M9 10 4 15l5 5" />
    <path d="M20 4v7a4 4 0 0 1-4 4H4" />
  </svg>
);
const Chevron = ({ back = false }: { back?: boolean }) => (
  <svg {...svg} className={back ? undefined : "fx-palette-enter"} width={14} height={14}>
    <path d={back ? "m15 18-6-6 6-6" : "m9 18 6-6-6-6"} />
  </svg>
);
const KeyboardIcon = () => (
  <svg {...svg}>
    <rect x="2" y="5" width="20" height="14" rx="2" />
    <path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M7 15h10" />
  </svg>
);
const BellGlyph = () => (
  <svg {...svg}>
    <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
    <path d="M13.73 21a2 2 0 0 1-3.46 0" />
  </svg>
);
const SlidersGlyph = () => (
  <svg {...svg}>
    <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12" />
    <circle cx="16" cy="6" r="2" />
    <circle cx="10" cy="12" r="2" />
    <circle cx="18" cy="18" r="2" />
  </svg>
);
const CheckAllGlyph = () => (
  <svg {...svg}>
    <path d="m2 12 5 5L18 6M13 16l1 1L22 8" />
  </svg>
);
const SidebarIcon = () => (
  <svg {...svg}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M9 4v16" />
  </svg>
);
