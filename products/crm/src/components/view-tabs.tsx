"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Check, MoreHorizontal, Plus, Save } from "lucide-react";
import { useConfirm } from "@brand/react/Dialog";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@brand/react/Popover";
import { buttonClass } from "@brand/react/controls";
import { toast } from "@brand/react/toast-store";
import { cx } from "@/components/ui";
import { deleteViewAction, pinViewAction, saveViewAction } from "@/app/(crm)/saved-view-actions";
import { VIEW_LISTS, viewQuery, viewShowing, type ViewList } from "@/modules/saved-views/query";
import type { SavedView } from "@/modules/saved-views/service";

/** How many views show as tabs before the rest go under "+ n more". */
const TABS = 4;

/**
 * Saved views as tabs above every list (Corwin: "Views as tabs, saved
 * straight from the filters"): Default, then the views pinned to the sidebar,
 * then the others, the rest under "+ n more". When what is on screen differs
 * from the open view, the row offers Update view (your own) and Save as new
 * view, which is named from the filters in one click; a double-click on a tab
 * renames it there, and its ⋯ says who sees it, pins it, moves it and deletes
 * it. The open view is the one the address shows, else the last one opened
 * here, so changing a filter keeps its tab open with Update view beside it.
 */
export function ViewTabs({ list, views, admin }: { list: ViewList; views: SavedView[]; admin: boolean }) {
  const search = useSearchParams();
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const [renaming, setRenaming] = useState<string | null>(null);
  const key = `fennec.openView.${list}`;
  const [remembered, setRemembered] = useState<string | null>(null);
  const remember = (id: string | null) => {
    setRemembered(id);
    try {
      if (id) sessionStorage.setItem(key, id);
      else sessionStorage.removeItem(key);
    } catch {
      // Storage off (a private window): the open view is then only the one the address shows.
    }
  };
  useEffect(() => {
    try {
      setRemembered(sessionStorage.getItem(key));
    } catch {
      setRemembered(null);
    }
  }, [key]);

  const here = viewQuery(list, search).query;
  const exact = viewShowing(list, search, views);
  useEffect(() => {
    if (exact) remember(exact.id);
  }, [exact?.id]);
  // The plain list is Default, whatever was open before.
  const open = exact ?? (here ? views.find((v) => v.id === remembered) : undefined) ?? null;
  const changed = open ? viewQuery(list, open.query).query !== here : here !== "";

  // Pinned first, then the rest in the menu's order; the open one is always a tab.
  const ordered = [...views.filter((v) => v.pinned), ...views.filter((v) => !v.pinned)];
  let tabs = ordered.slice(0, TABS);
  if (open && !tabs.includes(open)) tabs = [...tabs.slice(0, TABS - 1), open];
  const more = ordered.filter((v) => !tabs.includes(v));

  const act = (run: () => Promise<{ error?: string }>, done?: string) =>
    start(async () => {
      const result = await run();
      if (result.error) toast(result.error, { tone: "danger" });
      else if (done) toast(done, { tone: "success" });
    });
  const rename = (view: SavedView, value: string) => {
    setRenaming(null);
    const name = value.trim().slice(0, 60);
    if (name && name !== view.name) act(() => saveViewAction({ viewId: view.id, name }));
  };
  // A place is among the viewer's own views of this list, which is what the service numbers.
  const mine = views.filter((v) => v.mine);
  const shift = (view: SavedView, by: -1 | 1) => {
    const at = mine.indexOf(view) + 1 + by;
    if (at >= 1 && at <= mine.length) act(() => saveViewAction({ viewId: view.id, position: at }));
  };
  const remove = (view: SavedView) =>
    void confirm({ title: `Delete “${view.name}”?`, message: "Anyone who pinned it loses it from their sidebar.", confirmLabel: "Delete view" }).then((yes) => {
      if (!yes) return;
      if (open?.id === view.id) remember(null);
      act(() => deleteViewAction(view.id), `Deleted “${view.name}”`);
    });

  const tabClass = (on: boolean) =>
    cx(
      "-mb-px flex h-10 shrink-0 items-center gap-1.5 border-b-2 px-2 text-xs font-semibold whitespace-nowrap sm:px-3 sm:text-sm",
      on ? "border-accent-500 text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
    );
  const dot = <span aria-label="changed" title="What is on screen differs from this view" className="size-1.5 rounded-full bg-accent-500" />;

  return (
    <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2" data-view-tabs="">
      <nav aria-label="Saved views" className="-mx-1 flex min-w-0 max-w-full items-end gap-1 overflow-x-auto overflow-y-hidden border-b border-border/60 px-1">
        <Link href={VIEW_LISTS[list].path} onClick={() => remember(null)} aria-current={!open && !changed ? "page" : undefined} className={tabClass(!open)}>
          Default
          {!open && changed ? dot : null}
        </Link>
        {tabs.map((view) => {
          const on = open?.id === view.id;
          return (
            <div key={view.id} className={cx(tabClass(on), "pr-1")}>
              {renaming === view.id ? (
                <input
                  autoFocus
                  defaultValue={view.name}
                  maxLength={60}
                  aria-label={`Name of ${view.name}`}
                  className="fx-input fx-input-sm w-48"
                  onBlur={(event) => rename(view, event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") rename(view, event.currentTarget.value);
                    if (event.key === "Escape") setRenaming(null);
                  }}
                />
              ) : (
                <Link
                  href={view.href}
                  onClick={() => remember(view.id)}
                  onDoubleClick={(event) => {
                    if (!view.canEdit) return;
                    event.preventDefault();
                    setRenaming(view.id);
                  }}
                  aria-current={on && !changed ? "page" : undefined}
                  title={view.canEdit ? "Double-click to rename" : view.ownerName && !view.mine ? `Saved by ${view.ownerName}` : undefined}
                  className="max-w-56 truncate"
                >
                  {view.name}
                </Link>
              )}
              {on && changed ? dot : null}
              {on ? (
                <Menu>
                  <MenuTrigger className="fx-btn fx-btn-ghost fx-btn-icon size-6 pointer-coarse:size-9" aria-label={`More for ${view.name}`} disabled={pending}>
                    <MoreHorizontal aria-hidden className="size-4" />
                  </MenuTrigger>
                  <MenuContent align="start" aria-label={view.name} className="w-64">
                    {view.canEdit ? <MenuItem onSelect={() => setRenaming(view.id)}>Rename</MenuItem> : null}
                    {view.canEdit && admin ? (
                      <MenuItem onSelect={() => act(() => saveViewAction({ viewId: view.id, visibility: view.visibility === "org" ? "private" : "org" }), view.visibility === "org" ? "Only you see it now" : "Everyone sees it now")}>
                        <Check aria-hidden className={cx("size-4", view.visibility !== "org" && "invisible")} />
                        Shared with everyone
                      </MenuItem>
                    ) : null}
                    <MenuItem onSelect={() => act(() => pinViewAction(view.id, !view.pinned), view.pinned ? "Off the sidebar" : "Pinned to the sidebar")}>
                      <Check aria-hidden className={cx("size-4", !view.pinned && "invisible")} />
                      Pinned to the sidebar
                    </MenuItem>
                    {view.canEdit && mine.length > 1 ? (
                      <>
                        <MenuItem disabled={mine.indexOf(view) === 0} onSelect={() => shift(view, -1)}>Move left</MenuItem>
                        <MenuItem disabled={mine.indexOf(view) === mine.length - 1} onSelect={() => shift(view, 1)}>Move right</MenuItem>
                      </>
                    ) : null}
                    {!view.canEdit ? <p className="px-2 py-1.5 text-xs text-muted-foreground">Saved by {view.ownerName ?? "someone else"}, so only they change it.</p> : null}
                    {view.canDelete ? (
                      <MenuItem tone="danger" onSelect={() => remove(view)}>
                        Delete view
                      </MenuItem>
                    ) : null}
                  </MenuContent>
                </Menu>
              ) : null}
            </div>
          );
        })}
        {more.length > 0 ? (
          <Menu>
            <MenuTrigger className={cx(tabClass(false), "cursor-pointer")}>+ {more.length} more</MenuTrigger>
            <MenuContent align="end" aria-label="More saved views" className="max-h-80 w-72 overflow-y-auto">
              {more.map((view) => (
                <MenuItem key={view.id} asChild>
                  <Link href={view.href} onClick={() => remember(view.id)}>
                    {view.name}
                  </Link>
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>
        ) : null}
      </nav>
      {changed ? (
        <div className="flex items-center gap-2 pb-1">
          {open?.canEdit ? (
            <button
              type="button"
              className={buttonClass({ variant: "secondary", size: "sm" })}
              disabled={pending}
              onClick={() => act(() => saveViewAction({ viewId: open.id, query: here }), `Updated “${open.name}”`)}
            >
              <Save aria-hidden className="size-4" />
              Update view
            </button>
          ) : null}
          <button
            type="button"
            className={buttonClass({ variant: open?.canEdit ? "ghost" : "secondary", size: "sm" })}
            disabled={pending}
            onClick={() => act(() => saveViewAction({ list, query: here }), "Saved as a new view. Double-click its tab to rename it.")}
          >
            <Plus aria-hidden className="size-4" />
            Save as new view
          </button>
        </div>
      ) : null}
    </div>
  );
}
