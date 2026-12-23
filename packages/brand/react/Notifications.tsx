"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { OPEN_NOTIFICATION_SETTINGS, type EmailWhen } from "../../shared/src/notifications/email.ts";
import { Avatar } from "./Avatar";
import { cx } from "./cx";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "./Dialog";
import { Segmented } from "./Filter";
import { Fox } from "./Fox";
import { queueCleared } from "./fox-eggs";
import { readingDirection, useLocale } from "./locale";
import type { NotificationsMessages } from "./messages/notifications";
import type { Align, Side } from "./overlay";
import { Popover, PopoverContent, PopoverTrigger, Tooltip } from "./Popover";
import { tabIds, tabKey } from "./tabs-state";
import { toast } from "./toast-store";
import type { EmailPreferencesState } from "./use-email-preferences";
import { askForDesktopPermission, askOnFirstGesture, desktopNoticesWanted, fireDesktopNotice, useDesktopNoticePref, useDesktopPermission } from "./desktop-notifications";
import { registerNotificationCommands } from "./notification-commands";
import { useNotificationFeed, type NotificationFeed, type NotificationFeedOptions } from "./use-notification-feed";
import {
  ALL_VIEW,
  UNREAD_VIEW,
  arrivalKey,
  arrivalKeys,
  arrivedRows,
  badgeText,
  bellLabel,
  groupByDay,
  rowTime,
  opensOnLead,
  unreadOf,
  type NotificationLike,
  type NotificationTone,
  type NotificationView,
} from "./notification-feed";

export { arrivedRows, badgeText, bellLabel, type NotificationTone, type NotificationView } from "./notification-feed";
export type { NotificationFeed, NotificationFeedOptions } from "./use-notification-feed";

/**
 * The suite's notification panel: the body of the bell's popover, drawn once
 * for every product that keeps an in-app feed (Corsac, Library, Pulse).
 *
 * It was two panels, each a flat list of grey sentences under a Clear all:
 * no faces, no kinds, no way to see only what is new, and in Corsac no way to
 * mark one thing read short of opening the panel, which marked everything.
 * This one draws each row as who did it (their face, the kind of event as a
 * small badge on it), what happened, and when, under a day heading; it has
 * All / Unread tabs plus any the product adds (Pulse's "Needs you"), Mark
 * all read, a per-row read and clear on hover, a two-step Clear all, and the
 * arrow keys between rows (Delete clears the focused one).
 *
 * The panel does not own the popover, the trigger or the fetch: every product
 * takes `NotificationBell` below, which is all three, over
 * `use-notification-feed.ts` for a polled feed or over a feed the product
 * already holds (Pulse's socket). Only a full-page inbox draws the panel
 * alone. A row press calls `onOpen` and the product routes; Next and TanStack
 * Router both work.
 *
 * Every action prop is optional, and a missing one hides its control: a feed
 * that cannot mark a single row read draws no tick.
 *
 * When the person's own read or clear empties what they are looking at, the
 * caught-up fox hops once and curls back up (Fox's `cheer`). A feed that
 * empties by itself (read on another device) gets no hop.
 *
 * **Notification settings open here too** (the `email` prop): a settings
 * button in the header, and one under the list, open the suite's settings
 * modal (`NotificationSettingsDialog`) over the page the person is on, never
 * a new page: each topic with its in-app switch and At once / Digest / Off,
 * the digest's schedule, a summary of what is mailed and Pause all email.
 * The choices are the product's (`@codefox/shared/notifications/email` is the
 * wire, `use-email-preferences.ts` the wiring). Inside a popover, the bell
 * passes `onOpenSettings` and mounts the modal beside the popover, so closing
 * the popover cannot take the modal with it; `NotificationBell` does that.
 */

/** The bell's email settings: the Email view's state (`useEmailPreferences`), or only a link to the product's page. */
export type NotificationEmailSettings = Partial<EmailPreferencesState> & {
  /** The product's notification settings page; the envelope's target when there is no `load`. */
  href?: string | null;
  /** Routes a press on a settings link (Next's router.push); without it the link is a plain page load. */
  onNavigate?: (href: string) => void;
};

export type NotificationItem = NotificationLike & {
  /** The sentence. May carry markup (a bold name); `label` is its plain text. */
  title: ReactNode;
  /** Plain text of the title, for the row's controls' accessible names. */
  label: string;
  /** A second line, clamped to two. */
  body?: string | null;
  /** Who did it. Drawn as their face; without one the icon stands alone. */
  actor?: {
    /** Actor name used for the avatar initials. */
    name: string;
    /** Actor image URL; missing or failed images fall back to initials. */
    image?: string | null
  } | null;
  /** The kind of event, a 14px glyph (a product's lucide icon, or inline SVG). */
  icon?: ReactNode;
  /** Colours the kind badge: success for done, danger for refused, warning for blocked. */
  tone?: NotificationTone;
  /** What it is about, beside the time (a document, a workstream). */
  context?: string | null;
};

// The stylesheet's tone words, which kept the old spellings.
const NOTIFICATION_TONE: Partial<Record<NotificationTone, string>> = { success: "good", warning: "warn" };

type Props<T extends NotificationItem> = {
  /** Undefined while the first load is in flight. */
  items: readonly T[] | undefined;
  /** Every unread notice, where `items` is only the newest page; without it the unread among `items`. */
  unread?: number;
  /** Older notices are there to read: draws the button under the last row. */
  more?: boolean;
  /** Adds the next page of older notices to `items`. */
  onOlder?: () => void;
  /** The load failed; the panel says so rather than claiming nothing happened. */
  failed?: boolean;
  /** Retries the failed load; omission hides the retry action. */
  onRetry?: () => void;
  /** Handles a row activation; the product owns navigation and marking it read. */
  onOpen: (item: T) => void;
  /** Marks the supplied notification ids read; omission hides per-row read controls. */
  onMarkRead?: (ids: string[]) => void;
  /** Marks the entire feed read; omission hides the header action. */
  onMarkAllRead?: () => void;
  /** Clears the supplied notification ids through row controls or Delete. */
  onDismiss?: (ids: string[]) => void;
  /** Clears the full feed after the panel's second confirmation press. */
  onClearAll?: () => void;
  /** Tabs after All and Unread. */
  views?: NotificationView<T>[];
  /** The id of one of `views` drawn before All (the suite bell's "this app" tab). The panel opens on it, or on All when everything unread is elsewhere. */
  defaultView?: string;
  /** The empty state's second line: what lands here. */
  emptyHint?: string;
  /** Under the list: a settings link, "View all". */
  footer?: ReactNode;
  /** Draws the settings buttons, and (with `load`) the settings modal behind them. */
  email?: NotificationEmailSettings;
  /** Opens the settings modal its owner mounts outside the popover; without it the panel mounts its own. */
  onOpenSettings?: () => void;
  /** With a settings page elsewhere (`email.href`), the Desktop switch sits under the list: it is this browser's own. */
  desktop?: { enabled: boolean; onEnabledChange: (on: boolean) => void };
  /** Additional classes on the notification panel. */
  className?: string;
};

const svg = (d: ReactNode, size = 16) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d}
  </svg>
);
const IconCheck = svg(<path d="M20 6 9 17l-5-5" />, 14);
const IconCheckAll = svg(<path d="m2 12 5 5L18 6M13 16l1 1L22 8" />);
const IconClose = svg(<path d="M18 6 6 18M6 6l12 12" />, 14);
const IconSweep = svg(<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v5M14 11v5" />);
const IconDot = svg(<circle cx="12" cy="12" r="3" fill="currentColor" />, 14);
const IconMail = svg(<><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></>);
const IconSettings = svg(<><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12" /><circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="18" r="2" /></>);
const IconPause = svg(<><circle cx="12" cy="12" r="9" /><path d="M10 9v6M14 9v6" /></>, 14);

/** The bell, for products whose trigger has no icon set of its own. */
export const BellIcon = ({ size = 18 }: {
  /** Icon width and height in CSS pixels; defaults to 18. */
  size?: number
}) =>
  svg(
    <>
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </>,
    size,
  );

/** The count on the bell. Sits in a `position: relative` trigger. */
export function NotificationBadge({ count, className }: {
  /** Unread count; non-positive counts hide the badge and large counts are capped. */
  count: number;
  /** Additional classes on the count badge. */
  className?: string
}) {
  const text = badgeText(count);
  if (!text) return null;
  return (
    <span className={cx("fx-notif-badge", className)} aria-hidden="true">
      {text}
    </span>
  );
}

/** Re-renders each minute so "12m ago" does not freeze while the panel is open. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** Notification feed with day groups, unread tabs, optional read and clear actions, and keyboard row navigation. */
export function NotificationPanel<T extends NotificationItem>({
  items,
  unread: unreadInAll,
  more = false,
  onOlder,
  failed = false,
  onRetry,
  onOpen,
  onMarkRead,
  onMarkAllRead,
  onDismiss,
  onClearAll,
  views = [],
  defaultView,
  emptyHint,
  footer,
  email,
  onOpenSettings,
  desktop,
  className,
}: Props<T>) {
  const { locale, timeZone, messages } = useLocale();
  const m = messages.notifications;
  const now = useMinuteClock();
  const lead = views.find((v) => v.id === defaultView);
  const tabs = [...(lead ? [lead] : []), ALL_VIEW as NotificationView<T>, UNREAD_VIEW as NotificationView<T>, ...views.filter((v) => v !== lead)];
  // Settled once, when there first are rows: reading the last one here must not move the person to another tab.
  const [viewId, setViewId] = useState<string | null>(null);
  if (viewId === null && items?.length) setViewId(lead && opensOnLead(items, lead) ? lead.id : "all");
  const view = tabs.find((t) => t.id === viewId) ?? tabs[0]!;
  const [confirmClear, setConfirmClear] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const tabsId = useId();
  // When the person last read or cleared something here, and how many rows
  // the view held before the latest change: a drop to none that follows
  // their own action is a queue they cleared.
  const actedAt = useRef(-Infinity);
  const before = useRef<number | null>(null);
  const [cheer, setCheer] = useState(0);
  const mine = <A extends unknown[]>(fn?: (...args: A) => void) =>
    fn &&
    ((...args: A) => {
      actedAt.current = Date.now();
      fn(...args);
    });
  const markRead = mine(onMarkRead);
  const markAllRead = mine(onMarkAllRead);
  const dismiss = mine(onDismiss);
  const clearAll = mine(onClearAll);

  // Clear all asks twice, then forgets it asked: a second press three seconds
  // later is a new decision, not the end of the old one.
  useEffect(() => {
    if (!confirmClear) return;
    const timer = setTimeout(() => setConfirmClear(false), 3_000);
    return () => clearTimeout(timer);
  }, [confirmClear]);

  const all = items ?? [];
  const unread = unreadInAll ?? unreadOf(all).length;
  const shown = all.filter(view.match);
  const groups = groupByDay(shown, now, timeZone);
  // Nothing left, or nothing left unread on the Unread tab: either way the
  // person is all caught up, and the fox is the sleeping one.
  const caughtUp = all.length === 0 || (view.id === UNREAD_VIEW.id && unread === 0);

  const left = items === undefined ? null : shown.length;
  useEffect(() => {
    const was = before.current;
    before.current = left;
    if (left === was) return;
    if (caughtUp && queueCleared(was, left, actedAt.current, Date.now())) setCheer((n) => n + 1);
    actedAt.current = -Infinity;
  }, [left, caughtUp]);

  const rows = () => [...(listRef.current?.querySelectorAll<HTMLElement>(".fx-notif-open") ?? [])];
  const onListKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const list = rows();
    const at = list.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    let next: number | null = null;
    if (event.key === "ArrowDown") next = Math.min(list.length - 1, at + 1);
    else if (event.key === "ArrowUp") next = Math.max(0, at - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = list.length - 1;
    else if ((event.key === "Delete" || event.key === "Backspace") && dismiss) {
      event.preventDefault();
      const id = list[at]!.dataset.id!;
      // Focus moves to the row that takes its place, not back to the top.
      (list[at + 1] ?? list[at - 1])?.focus();
      dismiss([id]);
      return;
    }
    if (next === null) return;
    event.preventDefault();
    list[next]?.focus();
  };

  // A tab's count in the locale's own digits, ungrouped as before (ar-EG writes ٣).
  const digits = new Intl.NumberFormat(locale, { useGrouping: false });
  const count = (tab: NotificationView<T>) => (tab.id === "all" ? all.length : tab.id === UNREAD_VIEW.id ? unread : all.filter(tab.match).length);
  // All and Unread are the library's own tabs, so their names are its words; a product's tabs keep theirs.
  const panelId = `${tabsId}-panel`;
  const tabLabel = (tab: NotificationView<T>) => (tab === ALL_VIEW ? m.all : tab === UNREAD_VIEW ? m.unread : tab.label);

  // The modal: its owner's (outside the popover), else the panel's own, else only a link to the product's page.
  const openSettings = onOpenSettings ?? (email?.load ? () => setSettingsOpen(true) : null);
  const emailHref = email?.href ?? null;
  const emailButton = openSettings ? (
    <Tooltip content={m.settings}>
      <button type="button" className="fx-notif-tool fx-notif-tool-settings" aria-label={m.settings} aria-haspopup="dialog" onClick={openSettings}>
        {IconSettings}
      </button>
    </Tooltip>
  ) : emailHref ? (
    <Tooltip content={m.settings}>
      <a className="fx-notif-tool" href={emailHref} aria-label={m.settings} onClick={routeWith(email?.onNavigate, emailHref)}>
        {IconSettings}
      </a>
    </Tooltip>
  ) : null;

  return (
    <div className={cx("fx-notif", className)}>
      <header className="fx-notif-head">
        <div className="fx-notif-heading">
          {/* Where the keyboard lands when the palette opens the panel (Popover focuses [data-autofocus]). */}
          <h2 className="fx-notif-title" tabIndex={-1} data-autofocus="">
            {m.title}
          </h2>
          {unread > 0 && <span className="fx-notif-count">{m.newCount(unread)}</span>}
        </div>
        <div className="fx-notif-tools">
          {markAllRead && unread > 0 && (
            <Tooltip content={m.markAllRead}>
              <button type="button" className="fx-notif-tool" aria-label={m.markAllRead} onClick={markAllRead}>
                {IconCheckAll}
                {/* Drawn on a phone only, where a tooltip has no hover to show it. */}
                <span className="fx-notif-tool-label" aria-hidden="true">{m.markAllRead}</span>
              </button>
            </Tooltip>
          )}
          {clearAll && all.length > 0 &&
            (confirmClear ? (
              <button
                type="button"
                className="fx-notif-tool fx-notif-tool-confirm"
                onClick={() => {
                  setConfirmClear(false);
                  clearAll();
                }}
              >
                {more ? m.clearAllLabel : m.clearCount(all.length)}
              </button>
            ) : (
              <Tooltip content={m.clearAll}>
                <button type="button" className="fx-notif-tool" aria-label={m.clearAllLabel} onClick={() => setConfirmClear(true)}>
                  {IconSweep}
                  <span className="fx-notif-tool-label" aria-hidden="true">{m.clearAll}</span>
                </button>
              </Tooltip>
            ))}
          {emailButton}
        </div>
      </header>

      {/* Nothing to filter, nothing to tab between. */}
      {all.length > 0 && (
        <div className="fx-notif-tabs" role="tablist" aria-label={m.views}>
          {tabs.map((tab) => {
            const n = count(tab);
            const selected = tab.id === view.id;
            return (
              <button
                key={tab.id}
                id={tabIds(tabsId, tab.id).tab}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={panelId}
                tabIndex={selected ? 0 : -1}
                className="fx-notif-tab"
                onClick={() => setViewId(tab.id)}
                onKeyDown={(event) => {
                  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                  const next = tabKey(tabs.map((t) => ({ value: t.id })), tab.id, event.key, "auto", readingDirection(event.currentTarget));
                  if (!next) return;
                  event.preventDefault();
                  document.getElementById(tabIds(tabsId, next.focus).tab)?.focus();
                  if (next.select !== undefined) setViewId(next.select);
                }}
              >
                {tabLabel(tab)}
                {n > 0 && <span className="fx-notif-tab-count">{n > 99 ? `${digits.format(99)}+` : `${digits.format(n)}${more && tab.id !== UNREAD_VIEW.id ? "+" : ""}`}</span>}
              </button>
            );
          })}
        </div>
      )}

      <div
        className="fx-notif-scroll"
        ref={listRef}
        onKeyDown={onListKey}
        {...(all.length > 0 ? { id: panelId, role: "tabpanel", "aria-labelledby": tabIds(tabsId, view.id).tab } : {})}
      >
        {items === undefined && !failed ? (
          <div className="fx-notif-loading" aria-busy="true" aria-label={m.loading}>
            {[0, 1, 2].map((i) => (
              <div key={i} className="fx-skel-row">
                <span className="fx-skel" style={{ width: 32, height: 32, borderRadius: 999 }} />
                <span className="fx-skel-row-text">
                  <span className="fx-skel" style={{ width: `${80 - i * 12}%` }} />
                  <span className="fx-skel" style={{ width: "30%", height: 10 }} />
                </span>
              </div>
            ))}
          </div>
        ) : failed && all.length === 0 ? (
          <div className="fx-notif-empty" role="alert">
            <Fox moment="error" className="fx-notif-fox" />
            <p className="fx-notif-empty-title">{m.loadFailed}</p>
            {onRetry && (
              <button type="button" className="fx-btn fx-btn-sm" onClick={onRetry}>
                {m.tryAgain}
              </button>
            )}
          </div>
        ) : groups.length === 0 ? (
          <div className="fx-notif-empty">
            <Fox moment={caughtUp ? "empty" : "noMatches"} cheer={cheer} className="fx-notif-fox" />
            <p className="fx-notif-empty-title">{caughtUp ? m.caughtUp : m.nothingIn(tabLabel(view))}</p>
            <p className="fx-notif-empty-hint">
              {all.length > 0 ? (
                <button type="button" className="fx-notif-link" onClick={() => setViewId("all")}>
                  {m.showEverything}
                </button>
              ) : (
                emptyHint
              )}
            </p>
          </div>
        ) : (
          groups.map((group) => (
            <section key={group.day} className="fx-notif-group" aria-label={m.days[group.day]}>
              <h3 className="fx-notif-day">{m.days[group.day]}</h3>
              <ul className="fx-notif-list">
                {group.items.map((n) => (
                  <Row key={n.id} item={n} now={now} locale={locale} timeZone={timeZone} words={m} onOpen={onOpen} onMarkRead={markRead} onDismiss={dismiss} />
                ))}
              </ul>
            </section>
          ))
        )}
        {more && onOlder && all.length > 0 && (
          <div className="fx-notif-foot">
            <button
              type="button"
              className="fx-notif-link"
              onClick={() => {
                // The keyboard waits on the last row read: the older ones arrive under it, and this button may go.
                rows().at(-1)?.focus();
                onOlder();
              }}
            >
              {m.showOlder}
            </button>
          </div>
        )}
      </div>

      {(footer || openSettings || emailHref) && (
        <footer className="fx-notif-foot">
          {footer}
          {!openSettings && emailHref && (
            <a className="fx-notif-foot-settings" href={emailHref} onClick={routeWith(email?.onNavigate, emailHref)}>
              {IconSettings}
              {m.settings}
            </a>
          )}
          {!openSettings && desktop && <DesktopSwitch {...desktop} words={m} withLabel />}
          {openSettings && (
            <button type="button" className="fx-notif-foot-settings" aria-haspopup="dialog" onClick={openSettings}>
              {IconSettings}
              {m.settings}
            </button>
          )}
        </footer>
      )}
      {!onOpenSettings && email?.load && <NotificationSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} email={email} />}
    </div>
  );
}

function Row<T extends NotificationItem>({
  item,
  now,
  locale,
  timeZone,
  words: m,
  onOpen,
  onMarkRead,
  onDismiss,
}: {
  item: T;
  now: number;
  locale: string;
  timeZone?: string;
  words: NotificationsMessages;
  onOpen: (item: T) => void;
  onMarkRead?: (ids: string[]) => void;
  onDismiss?: (ids: string[]) => void;
}) {
  const unread = !item.readAt;
  return (
    <li className="fx-notif-row" data-unread={unread ? "" : undefined} data-tone={item.tone == null ? "neutral" : NOTIFICATION_TONE[item.tone] ?? item.tone}>
      {/* The controls sit beside the row's button rather than in it: a button
          inside a button is invalid, and a press on clear must never open. */}
      <button type="button" className="fx-notif-open" data-id={item.id} onClick={() => onOpen(item)}>
        <span className="fx-notif-lead">
          {item.actor ? (
            <>
              <Avatar name={item.actor.name} image={item.actor.image} size="md" />
              {item.icon && <span className="fx-notif-kind">{item.icon}</span>}
            </>
          ) : (
            <span className="fx-notif-glyph">{item.icon ?? IconDot}</span>
          )}
        </span>
        <span className="fx-notif-text">
          <span className="fx-notif-sentence">{item.title}</span>
          {item.body && <span className="fx-notif-body">{item.body}</span>}
          <span className="fx-notif-meta">
            <time dateTime={item.createdAt}>{rowTime(item.createdAt, now, locale, { timeZone, words: m })}{item.context && ","}</time>
            {item.context && <span className="fx-notif-context">{item.context}</span>}
          </span>
        </span>
        {unread && (
          <span className="fx-notif-dot">
            <span className="fx-sr-only">{m.unreadMark}</span>
          </span>
        )}
      </button>
      {(onDismiss || (onMarkRead && unread)) && (
        <span className="fx-notif-actions">
          {onMarkRead && unread && (
            <Tooltip content={m.markRead} side="bottom" align="end">
              <button type="button" className="fx-notif-action" aria-label={m.markReadLabel(item.label)} onClick={() => onMarkRead([item.id])}>
                {IconCheck}
              </button>
            </Tooltip>
          )}
          {onDismiss && (
            <Tooltip content={m.clear} side="bottom" align="end">
              <button type="button" className="fx-notif-action" aria-label={m.clearLabel(item.label)} onClick={() => onDismiss([item.id])}>
                {IconClose}
              </button>
            </Tooltip>
          )}
        </span>
      )}
    </li>
  );
}

/** The bell's desktop notices: how a row reads as one (null fires nothing for that row) and where its click goes. */
export type NotificationBellDesktop<Row extends NotificationLike> = {
  /** The notice for a row that arrived while the tab was hidden; the words are the product's. */
  toNotice: (row: Row) => { title: string; body?: string; tag?: string } | null;
  /** Routes the notice's click the product's way (the tab is focused first). */
  onOpen?: (row: Row) => void;
};

export type NotificationBellProps<Row extends NotificationLike, Item extends NotificationItem> = {
  /**
   * Pass `NotificationFeedOptions` for the bell to poll with `useNotificationFeed`, or supply a
   * `NotificationFeed` from an existing source such as a socket or query cache. It provides rows,
   * unread, failed, load, markRead(ids?) and clear(ids?). Without ids, `markRead()` and `clear()`
   * apply to every row.
   */
  feed: NotificationFeedOptions<Row> | NotificationFeed<Row>;
  /** One feed row as the panel draws it: its sentence, face, icon and tone. */
  toItem: (row: Row) => Item;
  /** Where an opened row goes. The row is already marked read and the popover closed. */
  onOpen?: (item: Item) => void;
  /** Side of the bell the panel opens on; defaults to bottom (a rail's bell takes right). Below 600px the panel is a full-width sheet under the bar whatever this says. */
  side?: Side;
  /** Alignment along that side; defaults to end. */
  align?: Align;
  /** The bell icon's size in CSS pixels; defaults to 18. */
  iconSize?: number;
  /** Replaces the bell glyph in the trigger (a product's own icon set); the badge still sits on it. */
  icon?: ReactNode;
  /** Classes on the wrapper, which places the bell in the product's bar or rail. */
  className?: string;
  /** Classes on the trigger button, which must stay `position: relative` for the badge. */
  triggerClassName?: string;
  /** Classes on the unread badge, to seat it on a trigger of another size. */
  badgeClassName?: string;
  /** The empty panel's line under the caught-up fox: what lands here. */
  emptyHint?: string;
  /** Tabs after All and Unread. */
  views?: NotificationView<Item>[];
  /** The id of one of `views` drawn before All. The panel opens on it, or on All when everything unread is elsewhere. */
  defaultView?: string;
  /** A slot below the list, such as a link to the full inbox. A function is handed `close`, for a link that routes in the app. */
  footer?: ReactNode | ((close: () => void) => ReactNode);
  /** The person's notification settings (`useEmailPreferences`): the panel's settings buttons open them in a modal. */
  email?: NotificationEmailSettings;
  /** Chrome notices for rows that arrive while the tab is hidden (`desktop-notifications.ts`), for a polled or a
   * supplied feed alike: a supplied feed's rows are watched for news (`arrivedRows`), and a row two bells both see
   * is announced once. Permission is asked on the person's first click or key press, and the settings dialog gains
   * the Desktop row that turns them off for this browser. Left out, the bell never notifies. */
  desktop?: NotificationBellDesktop<Row>;
};

const isSupplied = <Row extends NotificationLike>(feed: NotificationFeedOptions<Row> | NotificationFeed<Row>): feed is NotificationFeed<Row> =>
  typeof (feed as NotificationFeed<Row>).markRead === "function";

/**
 * The suite's one bell, for every product: the trigger (named with its unread count, the badge on it), the popover,
 * the panel with every control on, and the settings modal beside it. The product says where its feed is (or hands
 * over a feed it already holds), how a row reads (`toItem`) and where an opened row goes (`onOpen`, called after the
 * row is marked read and the popover closes); the bell does the rest.
 *
 * It sits in the sidebar and nowhere else: `ProductRail`'s `bell` (or `Rail`'s `headExtra` and `topbarExtra`), drawn
 * once in the rail head and once in the phone bar. Each mounted bell registers with the command palette
 * (`notification-commands.ts`), so Cmd+K offers Notifications, Notification settings and Mark all notifications as read
 * in every app; the command goes to whichever of the two is on screen.
 */
export function NotificationBell<Row extends NotificationLike, Item extends NotificationItem>(props: NotificationBellProps<Row, Item>) {
  const { feed } = props;
  return isSupplied(feed) ? <BellView {...props} feed={feed} watch /> : <PolledBell {...props} feed={feed} />;
}

function PolledBell<Row extends NotificationLike, Item extends NotificationItem>({ feed: options, ...props }: NotificationBellProps<Row, Item> & { feed: NotificationFeedOptions<Row> }) {
  const { desktop } = props;
  const feed = useNotificationFeed<Row>(
    desktop
      ? {
          ...options,
          onArrive: (row) => {
            if (!desktopNoticesWanted()) return;
            const notice = desktop.toNotice(row);
            if (notice) fireDesktopNotice(notice, () => desktop.onOpen?.(row));
          },
        }
      : options,
  );
  return <BellView {...props} feed={feed} watch={false} />;
}

/** Arrival keys already announced on this page: the rail's bell and the phone bar's both watch the same rows.
 * Capped, oldest dropped, so a long-lived tab cannot grow it without limit. */
const announced = new Set<string>();
const ANNOUNCED_CAP = 200;

function markAnnounced(key: string): void {
  announced.add(key);
  if (announced.size > ANNOUNCED_CAP) announced.delete(announced.values().next().value as string);
}

/** A supplied feed's news, as Chrome notices: the polled feed's loader does the same for its own rows. */
function useArrivals<Row extends NotificationLike>(rows: readonly Row[] | undefined, desktop: NotificationBellDesktop<Row> | undefined) {
  const seen = useRef<Set<string> | undefined>(undefined);
  const latest = useRef(desktop);
  latest.current = desktop;
  useEffect(() => {
    if (!rows) return;
    const fresh = arrivedRows(seen.current, rows);
    seen.current = arrivalKeys(rows);
    const wants = latest.current;
    // Only a hidden tab gets a notice: the person looking at the page sees the badge.
    if (!wants || !fresh.length || document.visibilityState !== "hidden" || !desktopNoticesWanted()) return;
    for (const row of fresh) {
      const key = arrivalKey(row);
      if (announced.has(key)) continue;
      markAnnounced(key);
      const notice = wants.toNotice(row);
      if (notice) fireDesktopNotice(notice, () => wants.onOpen?.(row));
    }
  }, [rows]);
}

function BellView<Row extends NotificationLike, Item extends NotificationItem>({
  feed,
  watch,
  toItem,
  onOpen,
  side = "bottom",
  align = "end",
  iconSize,
  icon,
  className,
  triggerClassName,
  badgeClassName,
  emptyHint,
  views,
  defaultView,
  footer,
  email,
  desktop,
}: Omit<NotificationBellProps<Row, Item>, "feed"> & { feed: NotificationFeed<Row>; watch: boolean }) {
  const [open, setOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const words = useLocale().messages.notifications;
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useArrivals(watch ? feed.rows : undefined, desktop);
  const desktopPref = useDesktopNoticePref();
  const notifies = Boolean(desktop) && desktopPref.enabled;
  useEffect(() => (notifies ? askOnFirstGesture() : undefined), [notifies]);
  // The choices are a page elsewhere (Admin's, for every app): the settings buttons lead there and no modal is mounted.
  const page = email?.load ? null : (email?.href ?? null);
  // The modal holds email choices, the Desktop row, or both.
  const hasModal = !page && (Boolean(email?.load) || Boolean(desktop));
  const hasSettings = hasModal || page !== null;
  const openSettings = () => {
    setOpen(false);
    if (page) window.location.assign(page);
    else setSettingsOpen(true);
  };
  // A mail's "change how often you get this" lands on the product's home with this in its address (`inbox-http.ts`).
  useEffect(() => {
    const here = new URL(window.location.href);
    if (!hasModal || !here.searchParams.has(OPEN_NOTIFICATION_SETTINGS) || !trigger.current?.getClientRects().length) return;
    here.searchParams.delete(OPEN_NOTIFICATION_SETTINGS);
    window.history.replaceState(window.history.state, "", here);
    setSettingsOpen(true);
  }, [hasModal]);
  // When whatever had the focus is gone (the popover that opened the modal, the palette that ran a command),
  // the keyboard goes home to the bell that is on screen rather than to <body>.
  const refocusBell = () => {
    const home = () => {
      const active = document.activeElement;
      // Focus still inside a dialog that has closed (it fades out before it unmounts) is as lost as <body>.
      const lost = !active || active === document.body || Boolean(active.closest("dialog:not([open])"));
      if (lost && (trigger.current?.getClientRects().length ?? 0) > 0) trigger.current?.focus();
    };
    requestAnimationFrame(() => requestAnimationFrame(home));
  };

  // The palette's commands (notification-commands.ts). The feed's functions are fresh each render, so the
  // registration reads the latest through a ref and re-registers only when what the palette shows changes.
  const latest = useRef(feed);
  latest.current = feed;
  useEffect(
    () =>
      registerNotificationCommands({
        unread: feed.unread,
        // The panel's own title takes the focus when it opens (Popover focuses [data-autofocus]).
        open: () => setOpen(true),
        openSettings: hasSettings ? openSettings : undefined,
        markAllRead: () => {
          latest.current.markRead();
          // No panel is open to show it, so say it: the toaster's polite live region.
          toast(words.allMarkedRead, { tone: "info" });
          refocusBell();
        },
        visible: () => (trigger.current?.getClientRects().length ?? 0) > 0,
      }),
    [feed.unread, hasSettings],
  );

  return (
    <div className={className} ref={wrapper}>
      {hasModal && (
        <NotificationSettingsDialog
          open={settingsOpen}
          onOpenChange={(next) => {
            setSettingsOpen(next);
            if (!next) refocusBell();
          }}
          email={email ?? {}}
          desktop={desktop ? { enabled: desktopPref.enabled, onEnabledChange: desktopPref.setEnabled } : undefined}
        />
      )}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger ref={trigger} className={triggerClassName} aria-label={bellLabel(feed.unread, words)} title={bellLabel(feed.unread, words)}>
          {icon ?? <BellIcon size={iconSize} />}
          <NotificationBadge count={feed.unread} className={badgeClassName} />
        </PopoverTrigger>
        <PopoverContent aria-label={words.title} side={side} align={align} sideOffset={8}>
          <NotificationPanel
            items={feed.rows?.map(toItem)}
            unread={feed.unread}
            more={feed.more}
            onOlder={feed.loadOlder}
            failed={feed.failed}
            onRetry={feed.load}
            onOpen={(item) => {
              if (!item.readAt) feed.markRead([item.id]);
              setOpen(false);
              onOpen?.(item);
            }}
            onMarkRead={feed.markRead}
            onMarkAllRead={() => feed.markRead()}
            onDismiss={feed.clear}
            onClearAll={() => feed.clear()}
            emptyHint={emptyHint}
            views={views}
            defaultView={defaultView}
            footer={typeof footer === "function" ? footer(() => setOpen(false)) : footer}
            email={email}
            onOpenSettings={hasModal ? openSettings : undefined}
            desktop={desktop ? { enabled: desktopPref.enabled, onEnabledChange: desktopPref.setEnabled } : undefined}
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}

/** This browser's desktop notices, on or off; turning it on asks the browser when it has not been asked. Nothing is drawn beside the feed where the browser cannot show them. */
function DesktopSwitch({ enabled, onEnabledChange, words, withLabel }: { enabled: boolean; onEnabledChange: (on: boolean) => void; words: NotificationsMessages; withLabel?: boolean }) {
  const permission = useDesktopPermission();
  if (withLabel && permission === "unsupported") return null;
  const control = (
    <label className="fx-notif-switch">
      <input
        type="checkbox"
        role="switch"
        checked={enabled && permission === "granted"}
        aria-label={words.desktopTitle}
        title={withLabel && permission === "denied" ? words.desktopBlocked : undefined}
        disabled={permission === "unsupported" || permission === "denied"}
        onChange={(e) => {
          if (e.currentTarget.checked && permission === "default") void askForDesktopPermission().then(() => onEnabledChange(true));
          else onEnabledChange(e.currentTarget.checked);
        }}
      />
      <span className="fx-notif-switch-track" aria-hidden="true" />
    </label>
  );
  if (!withLabel) return control;
  return (
    <span className="fx-notif-foot-desktop">
      <span aria-hidden="true">{words.desktopTitle}</span>
      {control}
    </span>
  );
}

/** A link's click routed through the product (a plain click only; a new-tab click stays the browser's). */
function routeWith(onNavigate: ((href: string) => void) | undefined, href: string) {
  if (!onNavigate) return undefined;
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(href);
  };
}

/**
 * The suite's notification settings, in a modal over the page the person is
 * on: what reaches them for each topic (the in-app feed, where the product
 * lets them turn it off, and email at once, in the digest or not at all), how
 * often the digest goes, a summary of what is mailed and Pause all email.
 * Every change is drawn at once and saved in the background: the summary says
 * Saving, then Saved, and a refused change puts the last answer back.
 */
export function NotificationSettingsDialog({
  open,
  onOpenChange,
  email,
  desktop,
  words,
}: {
  /** Whether the modal is open. */
  open: boolean;
  /** Called when it asks to open or close (Escape, the backdrop, Done). */
  onOpenChange: (open: boolean) => void;
  /** The choices and their wiring (`useEmailPreferences`), plus the optional link to the product's full page. */
  email: NotificationEmailSettings;
  /** The Desktop row's state (`useDesktopNoticePref`); the row asks the browser itself when turned on unasked. */
  desktop?: { enabled: boolean; onEnabledChange: (on: boolean) => void };
  /** The panel's words; defaults to LocaleProvider's messages.notifications. */
  words?: NotificationsMessages;
}) {
  const locale = useLocale();
  const permission = useDesktopPermission();
  const m = words ?? locale.messages.notifications;
  const { preferences, failed, saving, load, change, pauseAll, setInbox, setDigest, setExtra } = email;
  // Saved shows for a moment after the last save lands, then gets out of the way.
  const [saved, setSaved] = useState(false);
  const wasSaving = useRef(false);

  useEffect(() => {
    if (open) load?.();
    // Read once per opening; `load` is stable from the hook.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (saving) {
      wasSaving.current = true;
      setSaved(false);
      return;
    }
    if (!wasSaving.current) return;
    wasSaving.current = false;
    if (failed) return;
    setSaved(true);
    const timer = setTimeout(() => setSaved(false), 1_800);
    return () => clearTimeout(timer);
  }, [saving, failed]);

  const topics = preferences?.topics ?? [];
  const on = topics.filter((t) => t.email !== "off").length;
  const hasInbox = topics.some((t) => t.inbox !== undefined);
  // Per-topic choices exist at all (a bell with only the Desktop row has none), and email is one of them: a
  // server that cannot send mail (Cape's, or one not set up yet) offers no email column rather than a dead one.
  const hasTopics = Boolean(load || preferences);
  const mails = hasTopics && preferences?.mail !== false;
  const settingsHref = mails ? (preferences?.settingsHref ?? email.href ?? null) : null;
  const status = saving ? m.emailSaving : saved ? m.emailSaved : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" closeLabel={m.close} className="fx-notif-settings">
        <div className="fx-notif-settings-head">
          <span className="fx-notif-email-mark" data-off={mails && preferences && on === 0 ? "" : undefined} aria-hidden="true">
            {mails ? IconMail : <BellIcon />}
          </span>
          {/* First focus on the heading, not on Pause all, and with nothing scrolled out of view on a phone. */}
          <div className="fx-notif-settings-titles" tabIndex={-1} data-autofocus="">
            <DialogTitle>{m.settings}</DialogTitle>
            <DialogDescription>{mails ? m.settingsIntro : m.settingsIntroNoEmail}</DialogDescription>
          </div>
        </div>

        {mails && (
        <div className="fx-notif-settings-bar">
          <span className="fx-notif-email-summary" role="status" aria-live="polite">
            {preferences ? (on === 0 ? m.emailAllPaused : m.emailSummary(on, topics.length)) : m.emailLoading}
            {status && (
              <span className="fx-notif-email-status" data-saved={saved ? "" : undefined}>
                {", "}
                {status}
              </span>
            )}
          </span>
          {pauseAll && (
            <button type="button" className="fx-notif-email-pause" onClick={pauseAll} disabled={!preferences || on === 0}>
              {IconPause}
              {m.emailPauseAll}
            </button>
          )}
        </div>
        )}

        {preferences && !preferences.mail && (
          <p className="fx-notif-email-note" role="note">
            {m.emailMailOff}
          </p>
        )}
        {failed && (
          <p className="fx-notif-email-note" data-tone="danger" role="alert">
            {m.emailFailed}
            {!preferences && load && (
              <button type="button" className="fx-notif-link" onClick={load}>
                {m.tryAgain}
              </button>
            )}
          </p>
        )}

        {desktop && (
          <div className="fx-notif-settings-digest">
            <span className="fx-notif-email-what">
              <span className="fx-notif-email-label">{m.desktopTitle}</span>
              <span className="fx-notif-email-hint">
                {permission === "unsupported" ? m.desktopUnsupported : permission === "denied" ? m.desktopBlocked : m.desktopHint}
              </span>
            </span>
            <span className="fx-notif-settings-inbox">
              <DesktopSwitch {...desktop} words={m} />
            </span>
          </div>
        )}

        {mails && preferences?.digest && setDigest && (
          <div className="fx-notif-settings-digest">
            <span className="fx-notif-email-what">
              <span className="fx-notif-email-label">{m.digest}</span>
              <span className="fx-notif-email-hint">{m.digestHint}</span>
            </span>
            <Segmented
              size="sm"
              label={m.digest}
              value={preferences.digest.value}
              options={preferences.digest.options}
              onValueChange={setDigest}
              className="fx-notif-email-choice"
            />
          </div>
        )}

        {setExtra && preferences?.extras?.map((extra) => (
          <div key={extra.id} className="fx-notif-settings-digest">
            <span className="fx-notif-email-what">
              <span className="fx-notif-email-label">{extra.label}</span>
              {extra.hint && <span className="fx-notif-email-hint">{extra.hint}</span>}
            </span>
            <Segmented size="sm" label={extra.label} value={extra.value} options={extra.options} onValueChange={(value) => setExtra(extra.id, value)} className="fx-notif-email-choice" />
          </div>
        ))}

        {!hasTopics ? null : !preferences && !failed ? (
          <div className="fx-notif-loading" aria-busy="true" aria-label={m.emailLoading}>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="fx-skel-row">
                <span className="fx-skel-row-text">
                  <span className="fx-skel" style={{ width: `${46 - i * 6}%` }} />
                  <span className="fx-skel" style={{ width: "62%", height: 10 }} />
                </span>
                <span className="fx-skel" style={{ width: 168, height: 26, borderRadius: 999 }} />
              </div>
            ))}
          </div>
        ) : !mails && !hasInbox ? null : (
          <div className="fx-notif-settings-table" data-inbox={hasInbox ? "" : undefined} data-email={mails ? "" : undefined}>
            <div className="fx-notif-settings-cols" aria-hidden="true">
              <span>{m.topic}</span>
              {hasInbox && <span>{m.inApp}</span>}
              {mails && <span>{m.email}</span>}
            </div>
            <ul className="fx-notif-email-list">
              {topics.map((topic) => (
                <li key={topic.id} className="fx-notif-email-row" data-off={(!mails || topic.email === "off") && topic.inbox !== true ? "" : undefined}>
                  <span className="fx-notif-email-what">
                    <span className="fx-notif-email-label">
                      {topic.label}
                      {!topic.own && <span className="fx-notif-email-default">{m.emailDefault}</span>}
                    </span>
                    {topic.hint && <span className="fx-notif-email-hint">{topic.hint}</span>}
                  </span>
                  {hasInbox && (
                    <span className="fx-notif-settings-inbox">
                      {/* On a phone the column headings are gone, so each control says what it is. */}
                      {topic.inbox !== undefined && <span className="fx-notif-settings-cap" aria-hidden="true">{m.inApp}</span>}
                      {topic.inbox !== undefined && (
                        <label className="fx-notif-switch">
                          <input
                            type="checkbox"
                            role="switch"
                            checked={topic.inbox}
                            aria-label={m.inAppFor(topic.label)}
                            onChange={(e) => setInbox?.(topic.id, e.currentTarget.checked)}
                          />
                          <span className="fx-notif-switch-track" aria-hidden="true" />
                        </label>
                      )}
                    </span>
                  )}
                  {mails && (
                    <span className="fx-notif-settings-email">
                      <span className="fx-notif-settings-cap" aria-hidden="true">{m.email}</span>
                      <Segmented
                        size="sm"
                        label={m.emailFor(topic.label)}
                        value={topic.email}
                        options={topic.offers.map((when: EmailWhen) => ({ value: when, label: m.emailWhen[when] }))}
                        onValueChange={(when) => change?.({ [topic.id]: when as EmailWhen })}
                        className="fx-notif-email-choice"
                      />
                    </span>
                  )}
                </li>
              ))}
            </ul>
            {/* The tag says a topic is on a default; this says in plain words what that means (a tooltip has no touch). */}
            {topics.some((t) => !t.own) && <p className="fx-notif-email-hint fx-notif-settings-legend">{m.emailDefaultHint}</p>}
          </div>
        )}

        <div className="fx-notif-settings-foot">
          <span className="fx-notif-email-hint">
            {m.savesAsYouGo}
            {settingsHref && (
              <>
                {" "}
                <a href={settingsHref} className="fx-notif-email-more" onClick={routeWith(email.onNavigate, settingsHref)}>
                  {m.emailAllSettings}
                </a>
              </>
            )}
          </span>
          <DialogClose className="fx-btn fx-btn-primary">{m.done}</DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
