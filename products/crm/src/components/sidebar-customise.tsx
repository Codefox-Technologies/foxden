"use client";

import { useOptimistic, useState, useTransition, type ReactNode } from "react";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@brand/react/Popover";
import { useConfirm } from "@brand/react/Dialog";
import { toast } from "@brand/react/toast-store";
import { useTranslations } from "next-intl";
import { Icon } from "@brand/react/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@brand/react/Popover";
import { IconButton, buttonClass } from "@brand/react/controls";
import { cx } from "@/components/ui";
import { useSortable } from "@/components/sortable";
import { inPersonalOrder, type PageKey, type SidebarLayout } from "@/modules/settings/pages";
import type { SidebarLayoutInput } from "@/modules/settings/sidebar-layout";
import { saveSidebarLayoutAction, setPageForTeamAction } from "@/app/(crm)/sidebar-layout-actions";

type Page = { key: PageKey; label: string; icon: ReactNode };
type Group = { id: string; label?: string; pages: Page[] };

/**
 * "Customise sidebar" in the rail's account row (Corwin: "order the
 * sidebar for yourself"): each group's pages, dragged into the person's own
 * order within the group, and an eye to hide one from their rail. Saved for
 * them alone as each move or eye lands, as the Overview's Customise menu is.
 * `groups` holds every page the workspace shows, hidden ones included.
 */
export function SidebarCustomise({ groups, layout, teamHidden = [] }: { groups: Group[]; layout: SidebarLayout; teamHidden?: readonly { key: string; label: string }[] }) {
  const [pending, start] = useTransition();
  const [status, setStatus] = useState<{ error?: string; saved?: string }>({});
  const [shown, show] = useOptimistic(layout, (_current, next: SidebarLayout) => next);
  const ordered = groups.map((group) => {
    const keys = inPersonalOrder(group.pages.map((page) => page.key), shown.order);
    return { ...group, pages: keys.map((key) => group.pages.find((page) => page.key === key)!) };
  });
  const save = (input: SidebarLayoutInput, next: SidebarLayout, saved: string) => start(async () => {
    show(next);
    const result = await saveSidebarLayoutAction(input);
    setStatus(result.error ? { error: result.error } : { saved });
  });
  // A move saves the whole order, so a page added later still finds its usual place.
  const reorder = (id: string, pages: Page[]) => {
    const order = ordered.flatMap((group) => (group.id === id ? pages : group.pages).map((page) => page.key));
    save({ order }, { ...shown, order }, "Saved, for you only");
  };
  const flip = (key: PageKey) => {
    const off = shown.off.includes(key) ? shown.off.filter((k) => k !== key) : [...shown.off, key];
    save({ off }, { ...shown, off }, "Saved, for you only");
  };
  const customised = shown.order.length > 0 || shown.off.length > 0;

  return <Popover>
    <PopoverTrigger className="fx-rail-icon-btn" aria-label="Customise sidebar" title="Customise sidebar">
      <Icon name="panel-left" size={16} />
    </PopoverTrigger>
    <PopoverContent side="top" align="start" aria-label="Customise your sidebar" className="max-h-[min(44rem,calc(100dvh-16px))] w-[20rem] max-w-[calc(100vw-2rem)] overflow-y-auto p-2">
      <div className="border-b border-border px-2 pt-1 pb-2">
        <p className="text-sm font-semibold">Your sidebar</p>
        <p className="text-xs text-muted-foreground">Only you see these changes. Drag a page to move it within its group. A hidden page still opens from search and its address.</p>
        <p aria-live="polite" className="min-h-4 pt-1 text-xs">
          {status.error ? <span role="alert" className="text-danger-600">{status.error}</span> : status.saved && !pending ? <span className="text-success-600">{status.saved}</span> : null}
        </p>
      </div>
      {ordered.map((group) => <GroupRows key={group.id} group={group} off={shown.off} pending={pending} onMove={(pages) => reorder(group.id, pages)} onFlip={flip} />)}
      {/* What an admin hid for the team, from a sidebar item's menu (Corwin): back from here. */}
      {teamHidden.length ? (
        <section className="border-t border-border px-2 py-2" aria-label="Hidden for the team" data-team-hidden="">
          <p className="pb-1 text-xs font-medium text-muted-foreground">Hidden for the team</p>
          {teamHidden.map((page) => (
            <div key={page.key} className="flex items-center gap-2 py-0.5 text-sm">
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{page.label}</span>
              <button type="button" className={buttonClass({ variant: "ghost", size: "sm" })} disabled={pending}
                onClick={() => start(async () => {
                  const result = await setPageForTeamAction(page.key, false);
                  setStatus(result.error ? { error: result.error } : { saved: `${page.label} is back for the team` });
                })}>Show for the team</button>
            </div>
          ))}
        </section>
      ) : null}
      <div className="border-t border-border px-2 pt-2">
        <button type="button" className={buttonClass({ variant: "ghost", size: "sm" })} disabled={pending || !customised}
          onClick={() => save({ reset: true }, { order: [], off: [] }, "Back to the usual sidebar")}>Reset to default</button>
      </div>
    </PopoverContent>
  </Popover>;
}

function GroupRows({ group, off, pending, onMove, onFlip }: { group: Group; off: readonly string[]; pending: boolean; onMove: (pages: Page[]) => void; onFlip: (key: PageKey) => void }) {
  const t = useTranslations("configKit");
  const sortable = useSortable({ items: group.pages, keyOf: (page) => page.key, labelOf: (page) => page.label, onChange: (next) => onMove(next) });
  return <section className="py-1" aria-label={group.label}>
    {group.label && <p aria-hidden className="px-2 pt-1 pb-0.5 text-xs font-medium text-muted-foreground">{group.label}</p>}
    <ol>{sortable.items.map((page) => {
      const hidden = off.includes(page.key);
      return <li key={page.key} {...sortable.item(page.key)} className="flex items-center gap-1 rounded-md px-1 data-dragging:bg-accent-50">
        <IconButton type="button" aria-label={t("drag", { label: page.label })} title={t("dragHint")} disabled={pending || group.pages.length < 2}
          className="shrink-0 cursor-grab touch-none text-muted-foreground" {...sortable.grip(page.key)}>
          <Icon name="grip-vertical" className="size-4" />
        </IconButton>
        <span className={cx("flex min-w-0 flex-1 items-center gap-2 text-sm", hidden && "text-muted-foreground line-through")}>
          <span aria-hidden className="shrink-0 [&_svg]:size-4">{page.icon}</span>
          <span className="truncate">{page.label}</span>
        </span>
        <IconButton type="button" disabled={pending} aria-pressed={!hidden} onClick={() => onFlip(page.key)}
          aria-label={hidden ? `Show ${page.label} in your sidebar` : `Hide ${page.label} from your sidebar`}
          title={hidden ? "Show in your sidebar" : "Hide from your sidebar"}>
          {hidden ? <Icon name="eye-off" className="size-4" /> : <Icon name="eye" className="size-4 text-muted-foreground" />}
        </IconButton>
      </li>;
    })}</ol>
    {sortable.announcer}
  </section>;
}

/**
 * A sidebar item's ⋯ (Corwin: "Hide for the team" from the sidebar
 * item's menu, as Twenty's are): hide the page from your own sidebar, and for
 * an admin, from everyone's (the `pages_off` setting). A page hidden for the
 * team still has its data and its jobs; the Customise sidebar menu lists it
 * with Show for the team.
 */
export function SidebarItemMenu({ page, label, admin, off }: { page: PageKey; label: string; admin: boolean; off: readonly PageKey[] }) {
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const run = (work: () => Promise<{ error?: string }>, done: string) =>
    start(async () => {
      const result = await work();
      if (result.error) toast("Could not save that", { tone: "danger", description: result.error });
      else toast(done);
    });
  return (
    <Menu>
      <MenuTrigger className="fx-rail-icon-btn size-[26px]" aria-label={`Options for ${label}`} title="Options" disabled={pending} data-rail-menu={page}>
        <Icon name="ellipsis" size={15} />
      </MenuTrigger>
      <MenuContent align="start" side="right" aria-label={label} className="min-w-56">
        <MenuItem onSelect={() => run(() => saveSidebarLayoutAction({ off: [...off, page] }), `${label} is off your sidebar`)}>
          <Icon name="eye-off" size={15} />
          Hide from my sidebar
        </MenuItem>
        {admin ? (
          <MenuItem
            tone="danger"
            onSelect={() =>
              void confirm({
                title: `Hide ${label} for the team?`,
                message: "It leaves everyone's sidebar and search, and its address shows that it is hidden. Nothing in it is deleted, and its jobs and MCP tools keep running. Customise sidebar brings it back.",
                confirmLabel: "Hide for the team",
              }).then((yes) => yes && run(() => setPageForTeamAction(page, true), `${label} is hidden for the team`))
            }
          >
            <Icon name="users" size={15} />
            Hide for the team
          </MenuItem>
        ) : null}
      </MenuContent>
    </Menu>
  );
}

/** A switched-off page's "Show it for the team", an admin's (Corwin): the page comes straight back. */
export function ShowForTeamButton({ page, label }: { page: PageKey; label: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button type="button" className={buttonClass({ variant: "primary" })} disabled={pending} data-show-for-team={page}
        onClick={() => start(async () => {
          const result = await setPageForTeamAction(page, false);
          if (result.error) setError(result.error);
        })}>
        {label}
      </button>
      {error ? <p role="alert" className="text-xs text-danger-600">{error}</p> : null}
    </>
  );
}
