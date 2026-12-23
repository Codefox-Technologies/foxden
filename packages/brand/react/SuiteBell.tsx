"use client";

import type { ReactNode } from "react";
import { NotificationBell, type NotificationItem, type NotificationTone, type NotificationView } from "./Notifications";
import { placeName } from "../../shared/src/apps/places";
import type { Align, Side } from "./overlay";
import { useEmailPreferences } from "./use-email-preferences";

/**
 * The bell every product mounts, over the suite inbox. `source` is `inboxSource(...)`'s answer, decided on the
 * server: Admin's merged inbox while connected, else the product's own. A person whose Admin session has ended is
 * still signed in here, and then sees this product's own notices.
 */

/** One notice off the wire, as `inbox.ts` writes it (`app` and `appName` on the suite's merged feed). */
export type SuiteNotice = {
  id: string;
  app: string | null;
  appName?: string | null;
  topic: string;
  title: string;
  body: string | null;
  href: string | null;
  actorName: string | null;
  tone: NotificationTone | null;
  count: number;
  readAt: string | null;
  createdAt: string;
};

export type SuiteBellSource = { list: string; read?: string; preferences: string; suite: boolean; settings?: string; own?: { list: string; preferences: string } };

export type SuiteBellProps = {
  /** Where the bell reads and saves choices, decided on the server by `inboxSourceFromEnv`. */
  source: SuiteBellSource;
  /** The product as a registry id: the bell then calls it by its place in the suite (`apps/places.ts`). */
  app?: string;
  /** The product's name as Admin's feed writes it: how a notice with no link is known as its own. */
  product: string;
  /** Routes a path in this product (Next's `router.push`); a notice from another product is a full page load. */
  onNavigate?: (href: string) => void;
  /** Where `ProductRail` is drawing the bell (the argument of its `bell`): the panel's side and the button's look follow from it. */
  placement?: "rail" | "bar";
  /** Which side of the trigger the panel opens on. */
  side?: Side;
  /** How the panel lines up with the trigger. */
  align?: Align;
  /** The bell glyph's size in pixels. */
  iconSize?: number;
  /** A glyph in place of the bell. */
  icon?: ReactNode;
  /** Classes on the bell's outer wrapper, for its place in a rail or bar. */
  className?: string;
  /** Classes on the trigger button. */
  triggerClassName?: string;
  /** Classes on the unread badge. */
  badgeClassName?: string;
  /** The line under "No notifications" when the inbox is empty. */
  emptyHint?: string;
  /** A row under the list; given `close` when it needs to shut the panel. */
  footer?: ReactNode | ((close: () => void) => ReactNode);
};

const rowsOf = (body: unknown): SuiteNotice[] => (body as { data?: SuiteNotice[] }).data ?? [];

type Item = NotificationItem & { href: string | null; appName: string | null };

/** The app a notice came from, in the suite's words; null on a product's own feed. */
const nameOf = (n: SuiteNotice) => (n.appName ? placeName(n.app ?? "", n.appName) : null);

function toItem(n: SuiteNotice): Item {
  return {
    id: n.id,
    createdAt: n.createdAt,
    readAt: n.readAt,
    title: n.title,
    label: n.title,
    body: n.body,
    actor: n.actorName ? { name: n.actorName } : null,
    tone: n.tone ?? undefined,
    context: nameOf(n),
    href: n.href,
    appName: n.appName ?? null,
  };
}

/** A link on this origin (a path, or the suite feed's absolute form of one) goes through the product's router. */
function go(href: string | null, onNavigate?: (href: string) => void) {
  if (!href) return;
  const url = new URL(href, window.location.href);
  if (url.origin === window.location.origin && onNavigate) onNavigate(`${url.pathname}${url.search}${url.hash}`);
  else window.location.assign(url.href);
}

/**
 * This product's own notices on the merged feed: Admin stamps each with an absolute link on its product's origin,
 * so a link on this page's origin is this product's. A notice with no link falls back to the product's name.
 */
function fromHere(item: Item, product: string): boolean {
  if (item.href) {
    try {
      return new URL(item.href, window.location.href).origin === window.location.origin;
    } catch {
      return false;
    }
  }
  // No product's name on it: the notice came from this product's own inbox.
  return item.appName === null || item.appName === product;
}

const HERE = "here";

/** The bell in the rail head, and the 44px one beside the menu button in the phone bar. */
const PLACED = {
  rail: { side: "right", align: "start", triggerClassName: "fx-rail-icon-btn" },
  bar: { side: "bottom", align: "end", triggerClassName: "fx-menu-btn" },
} as const;

/**
 * The suite's one bell: every notice the source answers, with read, clear and the notice choices. On the suite's
 * merged feed it opens on a tab of this product's own notices, named after its place, or on All (every product's) when what is
 * unread is all from other products.
 */
export function SuiteBell({ source, app, product, onNavigate, placement, ...bell }: SuiteBellProps) {
  const own = useEmailPreferences(source.preferences, undefined, source.own?.preferences);
  // Connected, every app's choices are one page in Admin, and the bell leads there; alone, the product's own modal.
  const email = source.settings ? { href: `${source.settings}${app && app !== "management" ? `?from=${app}` : ""}` } : own;
  const name = app ? placeName(app, product) : product;
  const views: NotificationView<Item>[] = source.suite ? [{ id: HERE, label: name, match: (item) => fromHere(item, product) }] : [];
  return (
    <NotificationBell
      {...(placement ? PLACED[placement] : undefined)}
      {...bell}
      feed={{ list: source.list, read: source.read, fallback: source.own?.list, rows: rowsOf }}
      toItem={toItem}
      onOpen={(item) => go(item.href, onNavigate)}
      views={views}
      defaultView={source.suite ? HERE : undefined}
      email={email}
      desktop={{
        toNotice: (n) => ({ title: nameOf(n) ?? name, body: n.title, tag: `inbox-${n.id}` }),
        onOpen: (n) => go(n.href, onNavigate),
      }}
    />
  );
}
