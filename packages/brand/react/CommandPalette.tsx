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
  onOpenAssistant,
  onOpenPalette,
  openAssistant,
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
import { placeName, placeOf } from "../../shared/src/apps/places";
import { smartPalette } from "./PaletteSmart";
import { askView } from "./PaletteAsk";
import { ask as askAssistant, askState, asksFirst, onAsk, recallAsking, setAssistant } from "./palette-ask";
import type { SuiteOrigins } from "./palette-markdown";
import { poolRows, rankPalette, type RankedSection } from "./palette-rank.ts";

/**
 * The command palette, its shortcut sheet and the keys that open them, mounted once per shell as `<SuiteKeys>`. A
 * product supplies data only.
 * A page that owns ⌘K or `/` itself takes the key in the capture phase and calls `preventDefault()`: the palette
 * listens in the bubble phase and stands down on a handled event.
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
  /** Put after the rows of its own standing, however well it matched: an archived record (`palette-rank.ts`). */
  later?: boolean;
  /** Its place in the search answer it came from: kept among rows that match as well (`palette-rank.ts`). */
  order?: number;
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
  /** The app whose search answered the row (`palette-rank.ts`). */
  source?: string;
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

/**
 * Results that need a round trip, fetched 150ms after typing stops. A source that rejects says `failed` and the
 * reason, instead of reading as "Nothing matches".
 */
export type PaletteSource = ((
  term: string,
  signal: AbortSignal,
  /** Rows so far, before the source has finished: drawn at once, replaced by the next call or the answer. */
  emit?: (rows: PaletteCommand[]) => void,
) => Promise<PaletteCommand[]>) & {
  /** What did not happen, in the product's words ("Conversations could not be searched."); defaults to messages.palette.sourceFailed. */
  failed?: string;
};

/** Typing `prefix` first narrows to `groups`. */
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
  /** The suite's assistant: an "Ask: <query>" row, and Tab, ask it what is typed; ⌘K reopens it there. `SuiteKeys` supplies it where Admin says the assistant is set up. */
  ask?: PaletteAsk;
};

export type PaletteAsk = {
  /** Whether the list offers it. The conversation opens without this when a product asked for it (`openAssistant`). */
  offered: boolean;
  /** Opened on the conversation instead of the list, with this in its field. */
  open?: { draft: string };
  /** Where each app of this suite answers: the only places a link in an answer may go. */
  origins: SuiteOrigins;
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
  // The conversation replaces the list; closed on it earlier this page load, the palette reopens there.
  const [asking, setAsking] = useState<{ draft: string } | null>(() => (ask && !initialPanel && (ask.open || (ask.offered && recallAsking())) ? { draft: ask.open?.draft ?? "" } : null));
  const offered = !!ask?.offered;
  const resumes = useSyncExternalStore(onAsk, askState, askState).entries.length > 0;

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
      if (!offered || scope) return ranked;
      // Always offered; first when it reads as a question.
      const row: Section = { group: m.askGroup, commands: [{ id: ASK_ID, group: m.askGroup, label: m.askRow(term), hint: m.askRowHint, icon: <AskGlyph />, keys: ["Tab"] }] };
      return asksFirst(term) ? [row, ...ranked] : [...ranked, row];
    }
    // Idle: what was used last, then every group in the order given.
    const byId = new Map(pool.map((command) => [command.id, command]));
    const recents = scope ? [] : recent.flatMap((id) => byId.get(id) ?? []).slice(0, 4);
    const shown = new Set(recents.map((command) => command.id));
    const order = [...new Set([recentGroup, ...groups, ...pool.map((command) => command.group)])];
    const idle = order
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
    if (!offered || scope) return idle;
    const row: Section = { group: m.askGroup, commands: [{ id: ASK_ID, group: m.askGroup, label: resumes ? m.askRowResume : m.askRowIdle, hint: m.askRowHint, icon: <AskGlyph />, keys: ["Tab"] }] };
    // Under what was used last, so Enter still opens that.
    return recents.length ? [idle[0]!, row, ...idle.slice(1)] : [row, ...idle];
  }, [panel, term, commands, found, scope, recent, groups, idleHidden, idleLimit, recentGroup, offered, resumes, m]);

  const results = sections.flatMap((section) => section.commands);
  const index = Math.min(active, Math.max(0, results.length - 1));
  // Claimed before paint, so the ordinary line never flashes first.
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

  /** Into the conversation, with what is typed asked at once; while an answer is on its way it waits in the field. */
  function startAsking() {
    const waits = askState().busy;
    if (term && !waits) askAssistant(term);
    setAsking({ draft: waits ? term : "" });
  }

  function choose(command: PaletteCommand | undefined, newTab = false) {
    if (!command || command.inert) return;
    if (command.id === ASK_ID) return startAsking();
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
    // After the palette has closed and handed focus back, so a command that opens another dialog returns focus to the
    // same place.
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
    else if (event.key === "Tab" && !event.shiftKey && offered && !panel) {
      // Any query asks the assistant instead; Tab leaves the field nowhere else in a palette.
      event.preventDefault();
      startAsking();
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
      draft: asking.draft,
      origins: ask.origins,
      navigate,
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
        {offered && !panel && (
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
}: Omit<PaletteOptions, "commands" | "initialPanel" | "ask"> & {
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
  /** Panels that `openPalette(page)` can open directly, such as a destination picker for a new item. */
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
   * The same `suiteLinks` rows as the app switcher. Apps lists each other app and a separate row for
   * Admin's connections page. The palette fetches `/api/suite-links` by default. Pass the rows
   * when that route is on another origin.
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
  // With no Admin origin the smart half is off. The current app being Admin means the page's own origin (""), unless
  // the row names one.
  const adminLink = suiteLinks.find((link) => link.id === "management" && (link.href || (app ? link.id === app : link.current)));
  const adminOrigin = adminLink ? adminLink.href : null;
  const currentApp = app ?? suiteLinks.find((link) => link.current)?.id ?? null;
  const smart = useMemo(
    () => (adminOrigin === null ? null : smartPalette(adminOrigin, m, { current: currentApp, links: suiteLinks, navigate: palette.navigate })),
    // `palette.navigate` is a fresh closure each render in most products; the router it wraps is not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [adminOrigin, m, currentApp, suiteLinks],
  );
  // The assistant is offered only where Admin says it is set up, to a person signed in there.
  const assistant = useSyncExternalStore(onAsk, askState, askState);
  // A product asked for the conversation (`openAssistant`); `at` moves each time, so an open palette goes to it too.
  const [asked, setAsked] = useState<{ at: number; draft: string } | null>(null);
  const origins = useMemo<SuiteOrigins>(() => {
    const found = new Map<string, AppId>();
    for (const link of suiteLinks) if (link.href && URL.canParse(link.href)) found.set(new URL(link.href).origin, link.id);
    if (currentApp && typeof window !== "undefined") found.set(window.location.origin, currentApp);
    return found;
  }, [suiteLinks, currentApp]);
  useEffect(() => setAssistant({ adminOrigin, app: currentApp }), [adminOrigin, currentApp]);
  // Opening the palette lists every app's tools into Admin's cache, so the first keystroke is fast.
  useEffect(() => {
    if (open === "palette") smart?.warm();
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
        setAsked(null);
        setOpen(next === "shortcuts" ? "sheet" : "palette");
      }),
    [],
  );
  useEffect(
    () =>
      onOpenAssistant((question) => {
        // While an answer is on its way the question waits in the field.
        const waits = askState().busy;
        if (question && !waits) askAssistant(question);
        setPage("root");
        setAsked((was) => ({ at: (was?.at ?? 0) + 1, draft: waits ? question : "" }));
        setOpen("palette");
      }),
    [],
  );

  // `g` arms "Go to" mode for KEY_GAP_MS, and the document carries `data-fx-go`, which lights the rail's letters.
  // Capture phase, so a `g` jump is seen before any page's own handler.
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
        // The palette and the sheet swap for each other; any other dialog keeps the keyboard.
        if (event.defaultPrevented || (modalOpen() && !open)) return;
        event.preventDefault();
        setPage("root");
        setAsked(null);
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
          setAsked(null);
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
        label: placeName(link.id, link.name),
        hint: placeOf(link.id)?.line ?? link.tagline,
        search: [m.appSearch, link.name, link.id, link.mark],
        exact: [placeName(link.id, link.name), link.name],
        elsewhere: true,
        leading: suiteHead(link.id, link),
        href: link.href,
        run: leave(link.href),
      }));
    // Listed once typed for, and always under this app's own rows.
    const elsewhere = suiteLinks
      .filter((link) => link.href && !isCurrent(link))
      .flatMap((link) =>
        (SUITE_PAGES[link.id] ?? []).map((page) => ({
          id: `suitepage:${link.id}:${page.path}`,
          group: m.otherAppPages,
          label: page.label,
          hint: page.section ? `${placeName(link.id, link.name)}, ${page.section}` : placeName(link.id, link.name),
          search: [placeName(link.id, link.name), link.name, link.id, ...(page.section ? [page.section] : []), ...(page.search ?? [])],
          elsewhere: true,
          leading: suiteHead(link.id, link),
          href: `${link.href.replace(/\/+$/, "")}${page.path}`,
          run: leave(`${link.href.replace(/\/+$/, "")}${page.path}`),
        })),
      );
    // This app's own pages that its rail does not list; listed once typed for.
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
            key={asked?.at ?? 0}
            {...palette}
            sources={smart ? [...(palette.sources ?? []), ...smart.sources] : palette.sources}
            ask={{ offered: assistant.status === "ready", open: asked ?? undefined, origins }}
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
        // A product not on v9 keeps go mode's keys and draws nothing new.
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

/**
 * The visible way into the suite's assistant, for a rail or a page: it opens the palette on the conversation. Draw it
 * only where the assistant can answer (Admin connected, AI set up); `compact` is the icon alone (a collapsed rail).
 */
export function AssistantTrigger({
  label: suppliedLabel,
  compact = false,
  className = "",
}: {
  /** Button label; defaults to "Ask the assistant". */
  label?: string;
  /** Hides the text for a collapsed rail; defaults to false. */
  compact?: boolean;
  /** Additional CSS classes joined to the component classes. */
  className?: string;
}) {
  const { palette } = useLocale().messages;
  const label = suppliedLabel ?? palette.askTrigger;
  return (
    <button
      type="button"
      className={`fx-palette-trigger fx-ask-trigger${compact ? " is-compact" : ""} ${className}`.trim()}
      onClick={() => openAssistant()}
      aria-label={compact ? label : undefined}
      title={compact ? label : undefined}
    >
      <AskGlyph />
      {!compact && <span>{label}</span>}
    </button>
  );
}

// Inline: this package has no icon dependency.
const svg = { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;
const SearchIcon = () => (
  <svg {...svg} className="fx-palette-search-icon">
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </svg>
);
const AskGlyph = () => (
  <svg {...svg}>
    <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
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
