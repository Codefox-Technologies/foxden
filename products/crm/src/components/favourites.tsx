"use client";

import { createContext, useContext, useEffect, useMemo, useOptimistic, useSyncExternalStore, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { Star } from "lucide-react";
import { Icon, type IconName } from "@brand/react/icons";
import { safeLocal } from "@brand/react/storage";
import { toastError } from "@brand/react/toast-store";
import { useSortable } from "@/components/sortable";
import { setFavouriteAction } from "@/app/(crm)/favourite-actions";
import { favouriteHref, favouriteKind, type Favourite, type FavouriteKind } from "@/modules/favourites/kinds";

/**
 * Favourites (Corwin, after Twenty): a star on each record page's
 * header, and the starred records at the top of the person's own sidebar,
 * dragged into their order, with an × to take one off. The layout reads them
 * once per request; every change saves through `setFavouriteAction`, which
 * redraws the layout.
 *
 * The star also notes the visit for the command menu's Recent rows, since it
 * is the one piece of every record page that knows the record's name.
 */

export const FAVOURITE_ICONS: Record<FavouriteKind, IconName> = {
  lead: "inbox",
  contact: "user-round",
  company: "building-2",
  deal: "kanban",
  partner: "heart-handshake",
};

const Starred = createContext<ReadonlySet<string>>(new Set());

/** Around the workspace: which records the person has starred, for the stars on record pages. */
export function FavouritesProvider({ ids, children }: { ids: readonly string[]; children: ReactNode }) {
  const set = useMemo(() => new Set(ids), [ids]);
  return <Starred.Provider value={set}>{children}</Starred.Provider>;
}

function useSave() {
  const t = useTranslations("nav.favourites");
  const [pending, start] = useTransition();
  const save = (input: Parameters<typeof setFavouriteAction>[0], optimistic?: () => void) =>
    start(async () => {
      optimistic?.();
      const result = await setFavouriteAction(input);
      if (result.error) toastError(t("failed"), new Error(result.error));
    });
  return { save, pending };
}

/** The star beside a record's name (lead, contact, company, opportunity, partner). */
export function FavouriteStar({ recordId, name }: { recordId: string; name: string }) {
  const t = useTranslations("nav.favourites");
  const starred = useContext(Starred).has(recordId);
  const [on, setOn] = useOptimistic(starred);
  const { save } = useSave();
  const kind = favouriteKind(recordId);
  useEffect(() => {
    if (kind) noteVisit({ recordId, kind, name, href: favouriteHref(kind, recordId) });
  }, [recordId, kind, name]);
  if (!kind) return null;
  return (
    <button
      type="button"
      className="inline-grid size-7 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground aria-pressed:text-warning-600"
      aria-pressed={on}
      aria-label={on ? t("remove") : t("add")}
      title={on ? t("remove") : t("add")}
      data-favourite-star=""
      onClick={() => save({ recordId, favourite: !on }, () => setOn(!on))}
    >
      <Star className="size-4" fill={on ? "currentColor" : "none"} aria-hidden />
    </button>
  );
}

/**
 * The sidebar's Favourites, above the pages. Nothing at all while there are
 * none, and none in the icon column, where a lead's mark is the Leads page's
 * own (the same call as a pinned view's).
 */
export function FavouritesSection({ items, collapsed }: { items: readonly Favourite[]; collapsed: boolean }) {
  const t = useTranslations("nav.favourites");
  const pathname = usePathname();
  const [shown, show] = useOptimistic(items as Favourite[]);
  const { save, pending } = useSave();
  const sortable = useSortable({
    items: shown,
    keyOf: (f) => f.recordId,
    labelOf: (f) => f.name,
    onChange: (next, moved) => save({ recordId: moved.recordId, position: next.indexOf(moved) + 1 }, () => show(next)),
  });
  if (!shown.length || collapsed) return null;
  return (
    <div className="fx-rail-group rail-favourites" role="group" aria-label={t("title")}>
      <div className="fx-rail-group-label" aria-hidden>{t("title")}</div>
      <ol>
        {sortable.items.map((f) => {
          const active = pathname === f.href;
          return (
            <li key={f.recordId} className="fx-rail-row" {...sortable.item(f.recordId)}>
              <Link
                href={f.href}
                aria-current={active ? "page" : undefined}
                className={`fx-rail-link${active ? " fx-rail-link-active" : ""}`}
              >
                <span className="fx-rail-icon"><Icon name={FAVOURITE_ICONS[f.kind]} size={16} /></span>
                <span className="fx-rail-label">{f.name}</span>
              </Link>
              {shown.length > 1 ? (
                <button type="button" className="fx-rail-pin rail-favourite-grip touch-none" disabled={pending}
                  aria-label={t("drag", { name: f.name })} title={t("drag", { name: f.name })} {...sortable.grip(f.recordId)}>
                  <Icon name="grip-vertical" size={14} />
                </button>
              ) : null}
              <button type="button" className="fx-rail-pin" disabled={pending}
                aria-label={t("removeOne", { name: f.name })} title={t("remove")}
                onClick={() => save({ recordId: f.recordId, favourite: false }, () => show(shown.filter((x) => x.recordId !== f.recordId)))}>
                <Icon name="x" size={14} />
              </button>
            </li>
          );
        })}
      </ol>
      {sortable.announcer}
    </div>
  );
}

/* ---------- recent records, for the command menu ---------- */

const RECENT_RECORDS = "fennec:recent-records";
/** The palette's own Recent list (`recentKey` in crm-keys.tsx): ids, newest first, five kept. */
const PALETTE_RECENT = "fennec:palette-recent";

/** The palette's id for a record: the same as its search hit's, so the two are one row. */
export function recordCommandId(kind: FavouriteKind, recordId: string): string {
  return `${kind === "contact" ? "person" : kind}:${recordId}`;
}

function readList<T>(key: string): T[] {
  try {
    const value: unknown = JSON.parse(safeLocal.get(key) ?? "[]");
    return Array.isArray(value) ? (value as T[]) : [];
  } catch {
    return [];
  }
}

/** A record page was opened: first in the palette's Recent, with what it needs to draw the row. */
function noteVisit(record: Favourite) {
  const id = recordCommandId(record.kind, record.recordId);
  safeLocal.set(RECENT_RECORDS, JSON.stringify([record, ...readList<Favourite>(RECENT_RECORDS).filter((r) => r.recordId !== record.recordId)].slice(0, 8)));
  safeLocal.set(PALETTE_RECENT, JSON.stringify([id, ...readList<string>(PALETTE_RECENT).filter((r) => r !== id)].slice(0, 5)));
  window.dispatchEvent(new Event(RECENT_RECORDS));
}

const subscribe = (change: () => void) => {
  window.addEventListener(RECENT_RECORDS, change);
  window.addEventListener("storage", change);
  return () => {
    window.removeEventListener(RECENT_RECORDS, change);
    window.removeEventListener("storage", change);
  };
};

/** The records opened last on this browser, newest first. */
export function useRecentRecords(): Favourite[] {
  const raw = useSyncExternalStore(subscribe, () => safeLocal.get(RECENT_RECORDS) ?? "[]", () => "[]");
  return useMemo(() => {
    try {
      const value: unknown = JSON.parse(raw);
      return Array.isArray(value) ? (value as Favourite[]).filter((r) => r && typeof r.recordId === "string" && favouriteKind(r.recordId) === r.kind) : [];
    } catch {
      return [];
    }
  }, [raw]);
}
