"use client";

import { Component, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { ArrowLeft, ArrowLeftRight, ArrowRight, Copy, Plus, Trash2 } from "lucide-react";
import { toast } from "@brand/react/toast-store";
import { AddCardTile, EditBar, EditCard, type CardAction, type EditScope } from "@/components/edit-mode";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { useSortable } from "@/components/sortable";
import { Badge } from "@/components/ui";
import { MAX_TABS, moveTab, nextTabId, nextWidgetId, tabOf, type Tab, type Width } from "@/modules/dashboards/spec";
import type { Hint } from "@/modules/dashboards/widgets";
import { defaultScopeWrites } from "@/modules/dashboards/defaults";
import { previewWidgetAction, saveDashboardAction, setDefaultDashboardAction } from "./actions";
import { skeletonFor } from "./widget-skeleton";
import { WidgetBuilder, type BuilderCatalog } from "./widget-builder";

/** A widget as the grid holds it: what is stored, untouched, plus what the chrome needs. */
export interface GridWidget {
  id: string;
  title: string;
  w: Width;
  /** A stored widget that no longer parses can be moved or removed, never edited. */
  editable: boolean;
  /** A builtin whose title is not its panel's own heading, so the grid shows the name it was given. */
  renamed?: boolean;
  raw: Record<string, unknown>;
}

/** Tailwind writes only classes it can see, so every span is spelled out. */
// A tablet in portrait sets the small cards two across, the rest full width;
// a small laptop (1024-1279) gives a quarter card half the row, since a
// quarter of it was ~170px and cut its name mid-word. From 1280 up, as drawn.
const SPAN: Record<Width, string> = {
  3: "lg:col-span-6 xl:col-span-3",
  4: "lg:col-span-4",
  6: "md:col-span-2 lg:col-span-6",
  8: "md:col-span-2 lg:col-span-8",
  12: "md:col-span-2 lg:col-span-12",
};

/**
 * The dashboard's grid. The bodies are rendered on the server, one per widget
 * id, each behind its own skeleton; this draws the chrome around them: the
 * hints, and in edit mode the shared edit mode of the Overview and the
 * dashboards (Corwin): a handle to drag a widget (or the arrow keys), a
 * ⋯ with Change, Rename, Duplicate and the tab it sits in, a ✕, and a corner
 * that resizes it to the four sizes. Add a card is the grid's last place. A
 * layout change edits local state and saves the widget list against the
 * version the last save returned, one save after another, so a move then a
 * resize can never conflict with itself, and nothing re-runs; Cancel saves
 * back the widgets and tabs Edit found. A new widget's body does not exist
 * yet: an added, duplicated or changed card shows the skeleton of its kind
 * in its place and is drawn alone, as is a renamed one, and nothing else on
 * the page is counted again (Corwin). The edit bar says Saving…,
 * Saved, or that a save failed with a Retry. With tabs, the grid
 * shows the open tab's widgets (`?tab=`) and the tab strip above it adds,
 * renames and removes them.
 */
export function DashboardGrid({
  dashboardId,
  version,
  editing,
  widgets: initial,
  tabs: initialTabs,
  tab: askedTab,
  bodies,
  hints,
  catalog,
  filters,
  kept,
  name,
  doneHref,
  defaultFor,
}: {
  dashboardId: string;
  version: number;
  editing: boolean;
  widgets: GridWidget[];
  tabs: Tab[];
  /** The tab the URL asks for; the first when it names none or one that is gone. */
  tab: string | null;
  bodies: Record<string, ReactNode>;
  hints: Record<string, Hint[]>;
  catalog: BuilderCatalog;
  /** The filters the page is showing, which the builder's preview uses and "Keep these filters" saves. */
  filters: Record<string, unknown>;
  /** The URL's filters and the open tab, which a card drawn alone links its records with. */
  kept: Record<string, string | string[]>;
  name: string;
  /** Where Done and Cancel go: the dashboard out of edit mode, its filters and tab kept. */
  doneHref: string;
  /**
   * Who this dashboard opens for by default, when an admin may change it on
   * Done (it is published for everyone and is somebody's default); null otherwise.
   */
  defaultFor?: EditScope | null;
}) {
  const t = useTranslations("dashboards");
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const [widgets, setWidgets] = useState(initial);
  const [tabs, setTabs] = useState(initialTabs);
  const [before, setBefore] = useState({ widgets: initial, tabs: initialTabs });
  const [leaving, setLeaving] = useState(false);
  // Cards drawn alone in edit mode, by id, until the page is drawn again; `busy` while one is counted.
  const [drawn, setDrawn] = useState<Record<string, { node?: ReactNode; renamed?: boolean; busy?: boolean }>>({});
  // The saves still on their way, and the last refusal, which the edit bar says.
  const [saving, setSaving] = useState(0);
  const [failed, setFailed] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [building, setBuilding] = useState<{ at: string | null } | null>(null);
  const [scope, setScope] = useState<EditScope>(defaultFor ?? "me");
  const open = tabOf(tabs, askedTab);
  const shown = widgets.filter((w) => tabOf(tabs, w.raw.tab) === open);
  const indexOf = (id: string) => widgets.findIndex((w) => w.id === id);
  const tabHref = (id: string) => {
    const next = new URLSearchParams(search.toString());
    next.set("tab", id);
    return `${pathname}?${next.toString()}`;
  };
  // What Undo puts a widget back into: the list as it is when Undo is pressed.
  const latest = useRef(widgets);
  latest.current = widgets;
  const versionRef = useRef(version);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  // Every id this session has used, removed ones included, so a new widget
  // never takes the id of one that Undo can still put back.
  const usedIds = useRef(new Set(initial.map((w) => w.id)));
  // Each Edit, and each return from it, starts from what is saved, not from the
  // last Edit (Corwin: a second Edit could not drag, and Done stayed
  // "Saving…"). Reset here rather than by a new grid, which mounted every card
  // again and showed every skeleton going into Edit and out (Corwin).
  const [mode, setMode] = useState(editing);
  if (mode !== editing) {
    setMode(editing);
    setWidgets(initial);
    setTabs(initialTabs);
    setBefore({ widgets: initial, tabs: initialTabs });
    setLeaving(false);
    setBuilding(null);
    setDrawn({});
    setSaving(0);
    setFailed(undefined);
    setSaved(false);
    setScope(defaultFor ?? "me");
  }
  useEffect(() => {
    versionRef.current = version;
    queue.current = Promise.resolve();
    usedIds.current = new Set(initial.map((w) => w.id));
    // Only on entering or leaving Edit: within it the saves carry the version.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);
  const freshId = () => {
    const id = nextWidgetId([...usedIds.current]);
    usedIds.current.add(id);
    return id;
  };

  /**
   * Every save waits for the one before and sends the version it returned.
   * Resolves to the refusal, if any; a save that throws (the network, the
   * server) is a refusal too, so the edit bar says it and the next save still runs.
   */
  const enqueue = (patch: Record<string, unknown>, refresh = false) => {
    setSaving((n) => n + 1);
    const done = queue.current.then(async () => {
      try {
        const result = await saveDashboardAction(dashboardId, { version: versionRef.current, ...patch });
        if (result.error || result.version === undefined) return result.error ?? t("saveFailed");
        versionRef.current = result.version;
        if (refresh) router.refresh();
        return undefined;
      } catch {
        return t("saveFailed");
      }
    });
    queue.current = done;
    void done.then((error) => {
      setSaving((n) => n - 1);
      setFailed(error);
      if (!error) setSaved(true);
    });
    return done;
  };

  const save = (next: GridWidget[], opts: { refresh?: boolean; tabs?: Tab[]; go?: string } = {}) => {
    setWidgets(next);
    if (opts.tabs) setTabs(opts.tabs);
    void enqueue({ widgets: next.map((w) => w.raw), ...(opts.tabs ? { tabs: opts.tabs } : {}) }, opts.refresh).then((error) => {
      // A refusal is said on the edit bar, with a Retry; a new tab is opened once it is saved, so the page it opens has it.
      if (!error && opts.go) router.push(tabHref(opts.go), { scroll: false });
    });
  };
  /** Retry sends the page as it stands now, which holds whatever the refused save had. */
  const retry = () => save(latest.current, { tabs });

  /** One card counted and drawn alone, in its place: its last body stays (dimmed) or its skeleton shows until then. */
  const draw = (id: string, raw: Record<string, unknown>) => {
    setDrawn((all) => ({ ...all, [id]: { ...all[id], busy: true } }));
    void previewWidgetAction(dashboardId, raw, filters, kept)
      .catch(() => ({ error: t("couldNotDraw", { title: String(raw.title ?? "") }), body: undefined, renamed: undefined }))
      .then((result) =>
        setDrawn((all) => ({
          ...all,
          [id]: {
            node: result.error ? <p role="alert" className="text-sm text-danger-700">{result.error}</p> : result.body,
            renamed: result.renamed,
          },
        })),
      );
  };

  const sortable = useSortable({
    items: shown.map((w) => w.id),
    keyOf: (id) => id,
    labelOf: (id) => widgets.find((w) => w.id === id)?.title ?? id,
    grid: true,
    // The open tab's widgets in their new order, where that tab's widgets were.
    onChange: (next) => {
      const moved = new Set(next);
      const queued = next.map((id) => widgets.find((w) => w.id === id)!);
      save(widgets.map((w) => (moved.has(w.id) ? queued.shift()! : w)));
    },
  });

  /** Done leaves edit mode; Cancel first saves back what Edit found. */
  const leave = (revert: boolean) => {
    setLeaving(true);
    const changed = JSON.stringify(widgets.map((w) => w.raw)) !== JSON.stringify(before.widgets.map((w) => w.raw)) || JSON.stringify(tabs) !== JSON.stringify(before.tabs);
    const saved = revert && changed ? enqueue({ widgets: before.widgets.map((w) => w.raw), tabs: before.tabs }) : queue.current.then(() => undefined);
    void saved.then(async (error) => {
      // Done also saves who it opens for, when an admin changed that (Corwin).
      for (const write of revert || !defaultFor || error ? [] : defaultScopeWrites(dashboardId, defaultFor, scope)) {
        const result = await setDefaultDashboardAction(write.dashboardId, write.scope).catch(() => ({ error: t("saveFailed") }));
        if (result.error) {
          error = result.error;
          break;
        }
      }
      if (error) {
        setLeaving(false);
        setFailed(String(error));
        return;
      }
      if (!revert) toast("Saved", { tone: "success" });
      // The address out of edit mode is drawn afresh (a dynamic page is never kept), so no
      // refresh after it: that counted every card a second time (Corwin).
      router.push(doneHref);
    });
  };

  const addTab = () => {
    if (tabs.length >= MAX_TABS) return;
    // The first tab added splits the one page in two: what is there is the first tab.
    const base = tabs.length > 0 ? tabs : [{ id: "tab_1", name: t("firstTab") }];
    const id = nextTabId(base.map((tab) => tab.id));
    save(widgets, { tabs: [...base, { id, name: t("newTab", { n: base.length + 1 }) }], go: id });
  };
  const renameTab = (id: string, value: string) => {
    const name = value.trim().slice(0, 40);
    if (name && name !== tabs.find((tab) => tab.id === id)?.name) save(widgets, { tabs: tabs.map((tab) => (tab.id === id ? { ...tab, name } : tab)) });
  };
  /** A removed tab's widgets go to the first tab left; with none left the dashboard is one page again. */
  const removeTab = (id: string) => {
    const gone = tabs.find((tab) => tab.id === id);
    const rest = tabs.filter((tab) => tab.id !== id);
    const moved = widgets.map((w) => {
      if (tabOf(tabs, w.raw.tab) !== id) return w;
      const { tab: _gone, ...raw } = w.raw;
      return { ...w, raw };
    });
    save(moved, { tabs: rest, ...(rest[0] ? { go: rest[0].id } : {}), refresh: rest.length === 0 });
    if (gone) toast(t("tabRemoved", { name: gone.name }), { tone: "success" });
  };
  const shiftTab = (id: string, by: -1 | 1) => {
    const next = moveTab(tabs, widgets.map((w) => w.raw), id, by);
    save(widgets.map((w, i) => ({ ...w, raw: next.widgets[i]! })), { tabs: next.tabs });
  };
  const setWidgetTab = (id: string, tab: string) =>
    save(widgets.map((w) => (w.id === id ? { ...w, raw: { ...w.raw, tab } } : w)));

  // A report draws its title in its body, so a renamed card is drawn again, alone.
  const update = (id: string, patch: { title?: string; w?: Width }) => {
    const next = widgets.map((w) => (w.id === id ? { ...w, ...patch, raw: { ...w.raw, ...patch } } : w));
    save(next);
    const renamed = next.find((w) => w.id === id);
    if (patch.title !== undefined && renamed) draw(id, renamed.raw);
  };

  const remove = (index: number) => {
    const gone = widgets[index]!;
    save(widgets.filter((_, i) => i !== index));
    toast(t("removed", { title: gone.title }), {
      tone: "success",
      action: {
        label: t("undo"),
        onClick: () => {
          const current = latest.current;
          save([...current.slice(0, index), gone, ...current.slice(index)]);
        },
      },
    });
  };

  const duplicate = (index: number) => {
    const source = widgets[index]!;
    const id = freshId();
    const copy = { ...source, id, raw: { ...source.raw, id } };
    save([...widgets.slice(0, index + 1), copy, ...widgets.slice(index + 1)]);
    draw(id, copy.raw);
  };

  /** A widget from the gallery: at the end of the open tab (Add a card), or in the place of `at` (Change). */
  const add = (draft: Record<string, unknown>, at: string | null) => {
    const id = freshId();
    const old = at ? widgets.find((w) => w.id === at) : undefined;
    const tab = old ? old.raw.tab : open;
    const raw = { ...draft, id, ...(tab ? { tab } : {}) };
    const fresh: GridWidget = { id, title: String(draft.title), w: draft.w as Width, editable: true, raw };
    save(old ? widgets.map((w) => (w.id === at ? fresh : w)) : [...widgets, fresh]);
    draw(id, raw);
  };

  const full = widgets.length >= 24;
  const actionsOf = (widget: GridWidget): CardAction[] => [
    { label: "Change", icon: <ArrowLeftRight className="size-4" aria-hidden />, onSelect: () => setBuilding({ at: widget.id }) },
    { label: t("duplicate"), icon: <Copy className="size-4" aria-hidden />, disabled: full, onSelect: () => duplicate(indexOf(widget.id)) },
    ...(tabs.length > 1
      ? tabs.filter((tab) => tab.id !== open).map((tab) => ({ label: `Move to ${tab.name}`, onSelect: () => setWidgetTab(widget.id, tab.id) }))
      : []),
  ];

  const openTab = tabs.find((tab) => tab.id === open);
  return (
    <div className="space-y-4">
      {editing ? (
        <EditBar
          what={name}
          scope={defaultFor ? { value: scope, onChange: setScope, hint: scope === "everyone" ? "Opens for everyone who has not chosen their own." : "Opens for you alone." } : null}
          onCancel={() => leave(true)}
          onDone={() => leave(false)}
          pending={leaving}
          status={{ saving: saving > 0, error: failed, saved: saved ? "Saved" : undefined, onRetry: retry }}
        >
          <button
            type="button"
            className="fx-btn fx-btn-sm"
            onClick={() => void enqueue({ filters }).then((error) => (error ? undefined : toast(t("filtersKept"), { tone: "success" })))}
          >
            {t("keepFilters")}
          </button>
          {/* With no tabs yet, Add a tab sits here rather than on a row of its own that pushed the cards down going into Edit (Corwin). */}
          {tabs.length === 0 ? (
            <button type="button" className="fx-btn fx-btn-sm" onClick={addTab}>
              <Plus className="size-4" aria-hidden />
              {t("addTab")}
            </button>
          ) : null}
        </EditBar>
      ) : null}
      {tabs.length > 0 ? (
        <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
          <SegmentedLinks
            variant="underline"
            label={t("tabs")}
            value={open ?? ""}
            options={tabs.map((tab) => ({ value: tab.id, label: tab.name }))}
            href={tabHref}
            className="min-w-0 max-w-full"
          />
          {editing ? (
            <div className="flex items-center gap-1 pb-1">
              {openTab ? (
                <>
                  <input
                    key={`${openTab.id}:${openTab.name}`}
                    defaultValue={openTab.name}
                    aria-label={t("tabName")}
                    maxLength={40}
                    className="fx-input fx-input-sm w-36"
                    onBlur={(event) => renameTab(openTab.id, event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") renameTab(openTab.id, event.currentTarget.value);
                    }}
                  />
                  {/* Moves the open tab along the strip (Corwin). */}
                  {([[-1, ArrowLeft, "moveTabLeft"], [1, ArrowRight, "moveTabRight"]] as const).map(([by, Icon, label]) => {
                    const at = tabs.findIndex((tab) => tab.id === openTab.id);
                    return (
                      <button
                        key={label}
                        type="button"
                        className="fx-btn fx-btn-ghost fx-btn-icon size-8"
                        aria-label={t(label)}
                        title={t(label)}
                        disabled={at + by < 0 || at + by >= tabs.length}
                        onClick={() => shiftTab(openTab.id, by)}
                      >
                        <Icon className="size-4" aria-hidden />
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    className="fx-btn fx-btn-ghost fx-btn-icon size-8 text-danger-700"
                    aria-label={t("removeTab")}
                    title={t("removeTab")}
                    onClick={() => removeTab(openTab.id)}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                </>
              ) : null}
              <button type="button" className="fx-btn fx-btn-ghost" disabled={tabs.length >= MAX_TABS} onClick={addTab}>
                <Plus className="size-4" aria-hidden />
                {t("addTab")}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      {shown.length === 0 && !editing ? (
        <p className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">{t("empty")}</p>
      ) : null}
      {/* grid-cols-1 lets a wide table scroll inside its card on a phone, and
          items-start keeps a tile from stretching to the height of a table beside it. */}
      <div className="grid grid-cols-1 items-start gap-6 md:grid-cols-2 lg:grid-cols-12">
        {sortable.items.map((id) => {
          const widget = widgets.find((w) => w.id === id)!;
          return (
            <EditCard
              key={widget.id}
              id={widget.id}
              name={widget.title}
              editing={editing}
              sort={sortable}
              disabled={leaving}
              span={(w) => SPAN[w ?? widget.w]}
              width={widget.editable ? widget.w : undefined}
              onWidth={(w) => update(widget.id, { w })}
              onRename={widget.editable ? (title) => update(widget.id, { title }) : undefined}
              actions={widget.editable ? actionsOf(widget) : []}
              onRemove={() => remove(indexOf(widget.id))}
            >
              <section aria-label={widget.title} className="min-w-0">
                {/* The clock is in the card's head; a filter the widget does not follow is said over it. */}
                {(hints[widget.id] ?? []).length > 0 ? (
                  <div className="mb-1.5 flex flex-wrap gap-1">
                    {hints[widget.id]!.map((hint) => (
                      <Badge key={hint} tone="neutral" className="text-[11px]">
                        {t(`hints.${hint}`)}
                      </Badge>
                    ))}
                  </div>
                ) : null}
                {/* A builtin panel draws its own fixed heading, so a name somebody gave it is shown above it. */}
                {(drawn[widget.id]?.renamed ?? widget.renamed) ? (
                  <p className="mb-1.5 line-clamp-2 text-xs font-medium text-muted-foreground" title={widget.title}>{widget.title}</p>
                ) : null}
                <WidgetErrorBoundary
                  fallback={
                    <p className="rounded-xl border border-border border-l-2 border-l-[var(--fx-warn)] bg-[var(--fx-surface)] px-4 py-3 text-sm">
                      {t("couldNotDraw", { title: widget.title })}
                    </p>
                  }
                >
                  {/* A card drawn alone shows its last body dimmed, or the skeleton of its kind, while it is counted. */}
                  <div
                    aria-busy={drawn[widget.id]?.busy || undefined}
                    className={drawn[widget.id]?.busy && (drawn[widget.id]?.node ?? bodies[widget.id]) ? "opacity-60 transition-opacity" : undefined}
                  >
                    {drawn[widget.id]?.node ?? bodies[widget.id] ?? skeletonFor(widget.raw as { kind: string; config?: unknown })}
                  </div>
                </WidgetErrorBoundary>
              </section>
            </EditCard>
          );
        })}
        {editing ? (
          <AddCardTile className="lg:col-span-4" disabled={full || leaving} label={full ? t("full") : "Add a card"} onAdd={() => setBuilding({ at: null })} />
        ) : null}
      </div>
      {sortable.announcer}
      {/* Its preview is drawn by the server and may still be loading as it closes: it waits in its own boundary, never by hiding the page. */}
      {editing ? (
        <Suspense fallback={null}><WidgetBuilder
          dashboardId={dashboardId}
          catalog={catalog}
          filters={filters}
          full={full}
          shown={building !== null}
          onShownChange={(isOpen) => !isOpen && setBuilding(null)}
          title={building?.at ? `Change ${widgets.find((w) => w.id === building.at)?.title ?? "this card"}` : "Add a card"}
          onAdd={(draft) => add(draft, building?.at ?? null)}
        /></Suspense>
      ) : null}
    </div>
  );
}

/** One widget that throws while drawing costs that widget, never the page. */
class WidgetErrorBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
