"use client";

import { attempt } from "@/lib/ui/attempt";
import { HeadBand } from "@/packages/brand/react/Frame";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";
import { draggable, dropTargetForElements, monitorForElements } from "@atlaskit/pragmatic-drag-and-drop/adapter/element-adapter";
import { combine } from "@atlaskit/pragmatic-drag-and-drop/combine";
import { attachClosestEdge } from "@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge/attach-closest-edge";
import { extractClosestEdge } from "@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge/extract-closest-edge";
import { liftPreview, scrollWindowWhileDragging, useSettle } from "@/components/dnd/drag";
import { moved } from "@/lib/ui/sortable";
import { ArrowLeft, ArrowRight, GripVertical, MoreHorizontal, Pencil, Plus, Trash2, Users, User } from "lucide-react";
import { Button, Chip } from "@/packages/brand/react/controls";
import { Drawer, DrawerHeader, useConfirm } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/packages/brand/react/Popover";
import { toast } from "@/packages/brand/react/toast-store";
import { ICON, ICON_SM } from "@/components/ui/icons";
import type { DashboardData, Widget, WidgetResult } from "@/lib/dashboards/types";
import type { BuilderCatalog } from "@/lib/ui/dashboards";
import { addWidgetAction, archiveDashboardAction, removeWidgetAction, renameWidgetAction, reorderWidgetsAction, updateDashboardAction } from "@/app/(work)/dashboards/actions";
import { WidgetBody } from "./WidgetBody";
import { KIND_ICONS, WidgetBuilder } from "./WidgetBuilder";
import { InlineTitle } from "@/components/ui/InlineTitle";

type Mode = "view" | "edit";
type Item = { widget: Widget; result: WidgetResult };

/** Only the owner, who gets a `catalog`, edits; an admin managing a shared one gets the "…" menu only. */
export function DashboardClient({ data, catalog, canShare }: { data: DashboardData; catalog: BuilderCatalog | null; canShare: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const d = data.dashboard;
  const editable = d.mine && !!catalog;
  const [mode, setMode] = useState<Mode>(editable && !data.widgets.length ? "edit" : "view");
  const [adding, setAdding] = useState(false);
  const [editingWidget, setEditingWidget] = useState<Widget | null>(null);
  const editing = editable && mode === "edit";
  // The order on screen: a drag moves it at once; the server's answer (a refresh) replaces it.
  const [items, setItems] = useState<Item[]>(data.widgets);
  useEffect(() => setItems(data.widgets), [data.widgets]);
  const act = (fn: () => Promise<{ error?: string }>, after?: () => void) =>
    start(async () => {
      const r = await attempt(fn());
      if (r.error) { toast(r.error, { tone: "danger" }); setItems(data.widgets); }
      else (after ?? (() => router.refresh()))();
    });
  const reorder = (next: Item[]) => {
    setItems(next);
    act(() => reorderWidgetsAction({ dashboardId: d.id, order: next.map((w) => w.widget.id) }));
  };
  const move = (i: number, by: -1 | 1) => {
    const next = [...items];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    reorder(next);
  };
  // A short pause after each change keeps the grid from flickering between two answers. Escape, or a drop off
  // the grid, puts everything back.
  const [preview, setDrawn] = useState<string[] | null>(null);
  // The drag's handlers read `live`, written with the state (a quick pointer can outrun a render).
  const setPreview = (v: string[] | null) => { live.current.preview = v; setDrawn(v); };
  const [landed, settle] = useSettle(700);
  const [arriving, setArriving] = useState<string | null>(null);
  useEffect(() => {
    if (!arriving || !items.some((w) => w.widget.id === arriving)) return;
    document.querySelector<HTMLElement>(`[data-widget="${arriving}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    settle(arriving);
    setArriving(null);
  }, [arriving, items, settle]);
  const shown = preview ? preview.map((id) => items.find((w) => w.widget.id === id)!).filter(Boolean) : items;
  const live = useRef({ items, reorder, preview });
  live.current = { items, reorder, preview };
  const quiet = useRef(0);
  /** Null for no change. */
  const orderAt = (source: Record<string | symbol, unknown>, targets: ReadonlyArray<{ data: Record<string | symbol, unknown> }>) => {
    const cur = live.current.preview;
    const target = targets.find((t) => t.data.kind === "db-widget");
    if (!cur || !target || target.data.id === source.id) return null;
    const edge = extractClosestEdge(target.data);
    const rest = cur.filter((id) => id !== source.id);
    const at = rest.indexOf(String(target.data.id)) + (edge === "right" || edge === "bottom" ? 1 : 0);
    const next = moved(cur, String(source.id), at);
    return next.join() === cur.join() ? null : next;
  };
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = grid.current;
    if (!el || !editing) return;
    return combine(
      scrollWindowWhileDragging(["db-widget"]),
      dropTargetForElements({ element: el, canDrop: ({ source }) => source.data.kind === "db-widget", getData: () => ({ kind: "db-grid" }) }),
      monitorForElements({
        canMonitor: ({ source }) => source.data.kind === "db-widget",
        onDragStart: () => setPreview(live.current.items.map((w) => w.widget.id)),
        onDrag: ({ source, location }) => {
          if (performance.now() < quiet.current) return;
          const next = orderAt(source.data, location.current.dropTargets);
          if (!next) return;
          quiet.current = performance.now() + 220;
          setPreview(next);
        },
        onDrop: ({ source, location }) => {
          // From where the pointer is now (a quick drag can end before any onDrag saw it).
          const late = orderAt(source.data, location.current.dropTargets);
          if (late) live.current.preview = late;
          const { items: cur, reorder: apply, preview: next } = live.current;
          setPreview(null);
          const onGrid = location.current.dropTargets.some((t) => t.data.kind === "db-grid" || t.data.kind === "db-widget");
          if (!next || !onGrid || next.join() === cur.map((w) => w.widget.id).join()) return;
          apply(next.map((id) => cur.find((w) => w.widget.id === id)!));
          settle(String(source.data.id));
        },
      }),
    );
  }, [editing, settle]);
  // Measured from the grid, so a scroll doesn't count.
  const drawn = useRef(new Map<string, DOMRect>());
  useLayoutEffect(() => {
    const el = grid.current;
    if (!el) return;
    const g = el.getBoundingClientRect();
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const now = new Map<string, DOMRect>();
    for (const w of el.querySelectorAll<HTMLElement>("[data-widget]")) {
      const r = w.getBoundingClientRect();
      const box = new DOMRect(r.left - g.left, r.top - g.top, r.width, r.height);
      now.set(w.dataset.widget!, box);
      const was = drawn.current.get(w.dataset.widget!);
      if (!reduce && was && (Math.abs(was.x - box.x) > 1 || Math.abs(was.y - box.y) > 1))
        w.animate?.([{ transform: `translate(${was.x - box.x}px, ${was.y - box.y}px)` }, { transform: "none" }], { duration: 240, easing: "cubic-bezier(0.16, 1, 0.3, 1)" });
    }
    drawn.current = now;
  });
  const who = d.mine ? (d.visibility === "workspace" ? "Shared with the workspace" : "Only you") : `Shared by ${d.ownerName}`;
  const openAdd = () => { setMode("edit"); setAdding(true); };
  const confirm = useConfirm();
  const saved = async (r: Promise<{ error?: string }>) => { const res = await r; if (res.error) return res.error; router.refresh(); return null; };
  const rename = editable ? (name: string) => saved(updateDashboardAction({ id: d.id, name })) : undefined;
  const renameWidget = (widgetId: string) => (editable ? (title: string) => saved(renameWidgetAction({ dashboardId: d.id, widgetId, title })) : undefined);
  const remove = (w: Widget) => act(() => removeWidgetAction({ dashboardId: d.id, widgetId: w.id }), () => {
    router.refresh();
    if (!w.definition) return;
    toast(`Removed ${w.title}`, {
      action: { label: "Undo", onClick: () => act(async () => {
        const r = await attempt(addWidgetAction({ dashboardId: d.id, kind: w.kind, title: w.title, definition: w.definition, position: w.position }));
        if (r.data) setArriving(r.data.id);
        return r;
      }) },
    });
  });
  const archive = async () => {
    const ok = await confirm({ title: `Delete ${d.name}?`, message: `${d.visibility === "workspace" ? "Everyone it is shared with loses it too. " : ""}The boards and their records stay as they are.`, confirmLabel: "Delete dashboard", tone: "danger" });
    if (ok) act(() => archiveDashboardAction(d.id), () => router.push("/dashboards"));
  };

  return (
    <div className="wl-page sx-dash" data-mode={editing ? "edit" : "view"}>
      <HeadBand className="sx-band">
      <header className="sx-dash-head">
        <div className="sx-dash-titles">
          <InlineTitle className="sx-board-title" value={d.name} label="Dashboard name" onSave={rename} />
          <p className="sx-dash-sub">
            <Chip tone="quiet">{d.visibility === "workspace" ? <Users {...ICON_SM} aria-hidden /> : <User {...ICON_SM} aria-hidden />}{who}</Chip>
            <span>Every figure counts only the records you can read{d.mine && d.visibility === "workspace" ? "; each person sees their own" : ""}.</span>
          </p>
        </div>
        <div className="sx-dash-actions">
          {editable && <Segmented size="sm" label="Mode" value={mode} options={[{ value: "view", label: "View" }, { value: "edit", label: "Edit" }]} onValueChange={(m) => setMode(m as Mode)} />}
          {editable && <Button size="sm" variant="primary" onClick={openAdd}><Plus {...ICON_SM} aria-hidden />Add widget</Button>}
          {(d.mine || d.canManage) && (
            <Menu>
              <MenuTrigger className="sx-icon-btn" aria-label="Dashboard actions" title="Dashboard actions"><MoreHorizontal {...ICON} aria-hidden /></MenuTrigger>
              <MenuContent align="end">
                {d.mine && canShare && (
                  <MenuItem disabled={pending} onSelect={() => act(() => updateDashboardAction({ id: d.id, visibility: d.visibility === "workspace" ? "personal" : "workspace" }))}>
                    {d.visibility === "workspace" ? "Make personal" : "Share with the workspace"}
                  </MenuItem>
                )}
                {!d.mine && <MenuItem disabled={pending} onSelect={() => act(() => updateDashboardAction({ id: d.id, visibility: "personal" }), () => router.push("/dashboards"))}>Unshare</MenuItem>}
                <MenuItem tone="danger" disabled={pending} onSelect={() => void archive()}>
                  <Trash2 {...ICON_SM} aria-hidden />Delete dashboard
                </MenuItem>
              </MenuContent>
            </Menu>
          )}
        </div>
      </header>
      </HeadBand>

      {!items.length ? (
        <section className="db-first" aria-labelledby="db-first-title">
          <div className="db-first-art" aria-hidden>
            <span className="db-first-tile db-first-big">1,284</span>
            <span className="db-first-tile db-first-cols"><i data-colour="sky" /><i data-colour="clay" /><i data-colour="moss" /><i data-colour="plum" /></span>
            <span className="db-first-tile db-first-batt"><i data-colour="moss" /><i data-colour="sand" /><i data-colour="rose" /></span>
          </div>
          <h2 id="db-first-title">{editable ? "Put your boards' numbers in one place" : "No widgets yet"}</h2>
          <p>{editable ? "Numbers, charts, status batteries, tables, timelines and workload, over any boards you can read." : "Its owner hasn't added any widgets."}</p>
          {editable && <Button variant="primary" onClick={openAdd}><Plus {...ICON_SM} aria-hidden />Add your first widget</Button>}
        </section>
      ) : (
        <div ref={grid} className="db-grid" data-sorting={preview ? "" : undefined}>
          {shown.map(({ widget, result }, i) => (
            <WidgetCard key={widget.id} widget={widget} result={result} editing={editing} pending={pending} first={i === 0} last={i === items.length - 1} landed={landed === widget.id}
              gone={editable && !!widget.definition && !widget.definition.source.boardIds.some((id) => catalog!.boards.some((b) => b.id === id))}
              onMove={(by) => move(i, by)} onRemove={() => remove(widget)} onRename={renameWidget(widget.id)}
              onEdit={editable && widget.definition ? () => setEditingWidget(widget) : undefined} />
          ))}
          {editing && (
            <button type="button" className="db-widget db-widget-add" onClick={() => setAdding(true)}>
              <span className="db-widget-add-icon" aria-hidden><Plus {...ICON} /></span>Add a widget
            </button>
          )}
        </div>
      )}

      {editable && editingWidget && (
        <Drawer open onClose={() => setEditingWidget(null)} size="md" aria-label={`Edit ${editingWidget.title}`}>
          <DrawerHeader title="Edit widget" subtitle={editingWidget.title} />
          <div className="db-panel">
            <WidgetBuilder key={editingWidget.id} dashboardId={d.id} catalog={catalog!} initial={editingWidget}
              onAdded={(id) => { setEditingWidget(null); setArriving(id); }} />
          </div>
        </Drawer>
      )}
      {editable && (
        <Drawer open={adding} onClose={() => setAdding(false)} size="md" aria-label="Add a widget">
          <DrawerHeader title="Add a widget" subtitle="Over any boards you can read." />
          <div className="db-panel">
            <WidgetBuilder dashboardId={d.id} catalog={catalog!} onAdded={(id) => { setAdding(false); setArriving(id); }}
              boards={[...items].reverse().find((w) => w.widget.definition)?.widget.definition?.source.boardIds} />
          </div>
        </Drawer>
      )}
    </div>
  );
}

function WidgetCard({ widget, result, editing, pending, first, last, landed, gone, onMove, onRemove, onRename, onEdit }: {
  widget: Widget; result: WidgetResult; editing: boolean; pending: boolean; first: boolean; last: boolean; landed: boolean;
  /** Its owner can open none of its boards any more: said, or its figure would read as a true nought. */
  gone: boolean;
  onMove: (by: -1 | 1) => void; onRemove: () => void; onRename?: (title: string) => Promise<string | null>;
  onEdit?: () => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const grip = useRef<HTMLButtonElement>(null);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!editing || !ref.current || !grip.current) return;
    const el = ref.current;
    return combine(
      draggable({
        element: el, dragHandle: grip.current, getInitialData: () => ({ kind: "db-widget", id: widget.id }),
        onGenerateDragPreview: ({ nativeSetDragImage, location }) => liftPreview({ nativeSetDragImage, source: el, input: location.current.input, tilt: 1.5 }),
        onDragStart: () => setDragging(true), onDrop: () => setDragging(false),
      }),
      dropTargetForElements({
        element: el, canDrop: ({ source }) => source.data.kind === "db-widget",
        getData: ({ input }) => attachClosestEdge({ kind: "db-widget", id: widget.id }, { element: el, input, allowedEdges: ["left", "right", "top", "bottom"] }),
      }),
    );
  }, [editing, widget.id]);
  const Icon = KIND_ICONS[widget.kind];
  return (
    <section ref={ref} className={`db-widget db-widget-${widget.kind}`} aria-label={widget.title} data-widget={widget.id} data-width={widget.width}
      data-sort={dragging ? "slot" : landed ? "landed" : undefined}>
      <header className="db-widget-head">
        {editing && <button ref={grip} type="button" className="db-grip" aria-label={`Drag ${widget.title}`} title="Drag to arrange" tabIndex={-1}><GripVertical {...ICON_SM} aria-hidden /></button>}
        <span className="db-widget-icon" data-kind={widget.kind} aria-hidden><Icon {...ICON_SM} /></span>
        <InlineTitle Tag="h2" className="db-widget-title" value={widget.title} label={`Name of ${widget.title}`} onSave={onRename} />
        {editing && (
          <div className="db-widget-tools">
            {onEdit && <button type="button" className="sx-icon-btn" aria-label={`Edit ${widget.title}`} title="Edit widget" disabled={pending} onClick={onEdit}><Pencil {...ICON_SM} aria-hidden /></button>}
            <button type="button" className="sx-icon-btn" aria-label={`Move ${widget.title} earlier`} disabled={pending || first} onClick={() => onMove(-1)}><ArrowLeft {...ICON_SM} aria-hidden /></button>
            <button type="button" className="sx-icon-btn" aria-label={`Move ${widget.title} later`} disabled={pending || last} onClick={() => onMove(1)}><ArrowRight {...ICON_SM} aria-hidden /></button>
            <button type="button" className="sx-icon-btn" aria-label={`Remove ${widget.title}`} disabled={pending} onClick={onRemove}><Trash2 {...ICON_SM} aria-hidden /></button>
          </div>
        )}
      </header>
      {gone ? <p className="db-error" role="status">Its boards are archived, or no longer shared with you. Edit it to choose others.</p> : <WidgetBody result={result} />}
    </section>
  );
}
