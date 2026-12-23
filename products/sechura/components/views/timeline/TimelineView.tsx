"use client";

import { formatDate } from "@codefox/shared/format/index.ts";
import { Alert } from "@/packages/brand/react/Notice";
import { NoMatch, type ViewFilter } from "@/components/views/ViewStates";
import { attempt } from "@/lib/ui/attempt";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { DEP_TYPES, DEP_TYPE_NAMES, LAG_MAX, type DepType } from "@/lib/core/schedule/model";
import type { Comparison } from "@/lib/core/schedule/baselines";
import type { ReschedulePlan } from "@/lib/core/schedule/plan";
import { applyScheduleAction, compareTimelineAction, previewScheduleAction } from "@/app/(work)/actions";
import { Scheduling, SchedulePreview } from "./Scheduling";
import type { FieldDef, Id, RecordRow } from "@/lib/core/types";
import { shiftFromKey, shiftValues, spanOf, TIMELINE_CAP, TIMELINE_PAGE, valuesForSpan, type DatedFields } from "@/lib/ui/dated-model";
import type { UiState } from "@/lib/ui/run";
import type { DatedItem, TimelineData } from "@/lib/ui/view-data";
import { toast } from "@/packages/brand/react/Toaster";
import { useLive } from "@/lib/ui/live";
import { useDatedItems, type MoveDates } from "../dated";
import { Segmented } from "@/packages/brand/react/Filter";
import { EmptyState } from "@/packages/brand/react/feedback";
import { ChartGantt, X } from "lucide-react";
import { Select } from "@/components/ui/Select";
import type { GanttLink, GanttTask, TimelineEngine, TimelineHandle, TimelineRange, TimelineZoom } from "./engine-types";
import { loadTimelineEngine } from "./load-engine";
import { EngineFailed, EngineWait } from "../EngineWait";

/**
 * An arrow is drawn between two loaded records only: the server never sends an edge to a record the viewer
 * can't read. The grid rows and the Dependencies panel are the keyboard path to what a drag does.
 */
type Props = {
  data: TimelineData;
  filter?: ViewFilter;
  board?: string;
  onChanged?: () => void;
  canConfigure?: boolean;
  checkboxes?: FieldDef[];
  canEdit: boolean;
  onOpen: (id: Id) => void;
  move: MoveDates;
  /** `recordId` waits for `targetId` (linked) or no longer does. */
  setDependency: (input: { recordId: Id; field: string; targetId: Id; linked: boolean; type?: DepType; lag?: number }) => Promise<UiState<RecordRow>>;
  /** The rows after `cursor`, up to `want`, or null on failure. */
  loadMore?: (cursor: string, want: number) => Promise<TimelineData | null>;
  /**
   * What the first page was read for. A new first page for the SAME query is a re-read, so the chart reads again
   * as far as it had loaded and keeps its place; for another query it starts over.
   */
  queryKey?: string;
  engine?: TimelineEngine;
};

// The engine (~600 KB) starts loading as this chunk evaluates, before the page hydrates.
if (typeof window !== "undefined") loadTimelineEngine().catch(() => {}); // the view asks again, and says so

export const HELP = "Use the arrow keys to move between rows and Enter to open a record. Alt with the arrow keys moves a bar: left and right by a day, up and down by a week.";
type DisplayItem = DatedItem & Pick<GanttTask, "critical" | "baseline" | "comparison">;
const toTask = (i: DisplayItem, parent?: string): GanttTask =>
  ({ milestone: i.milestone, pinned: i.pinned, critical: i.critical, baseline: i.baseline, comparison: i.comparison, id: i.id, text: i.title, displayId: i.displayId, ...spanOf(i), colour: i.colour, ...(parent ? { parent } : {}) });

/** A group's bar runs from its first start to its last end. `none` names the group of records without a value. */
export function toTasks(items: DatedItem[], none = "No stage"): GanttTask[] {
  // Grouped items carry `group` (null: no value); a timeline without groups sends none.
  if (!items.some((i) => i.group !== undefined)) return items.map((i) => toTask(i));
  const groups = new Map<string, { label: string; order: number; colour: string | null; items: DatedItem[] }>();
  for (const i of items) {
    const key = i.group?.key ?? "";
    const g = groups.get(key) ?? { label: i.group?.label ?? none, order: i.group?.order ?? Infinity, colour: i.group?.colour ?? null, items: [] };
    g.items.push(i);
    groups.set(key, g);
  }
  return [...groups.entries()].sort((a, b) => a[1].order - b[1].order || (a[1].label < b[1].label ? -1 : a[1].label > b[1].label ? 1 : 0)).flatMap(([key, g]) => {
    const spans = g.items.map((i) => spanOf(i));
    const id = `group:${key}`;
    return [
      { id, text: g.label, group: true, colour: g.colour, start: new Date(Math.min(...spans.map((x) => +x.start))), end: new Date(Math.max(...spans.map((x) => +x.end))) },
      ...g.items.map((i) => toTask(i, id)),
    ];
  });
}

const ZOOMS: Array<{ value: TimelineZoom; label: string }> = [{ value: "day", label: "Days" }, { value: "week", label: "Weeks" }, { value: "month", label: "Months" }];
/** Days for a few weeks, weeks for a season, months beyond: over the whole view's span when it comes in pages. */
export function defaultZoom(items: DatedItem[], extent?: TimelineData["extent"]): TimelineZoom {
  const range = axisRange(items, extent ?? null);
  if (!range) return "day";
  const days = (+range.end - +range.start) / 86_400_000;
  return days <= 45 ? "day" : days <= 200 ? "week" : "month";
}

/**
 * The whole view's span (`extent`) widened to every bar loaded so far, so the axis doesn't move as pages load.
 * Null without an extent: the engine fits the bars it has.
 */
export function axisRange(items: DatedItem[], extent: TimelineData["extent"]): TimelineRange | null {
  if (!items.length && !extent) return null;
  const spans = items.map((i) => spanOf(i));
  if (extent) spans.push(spanOf({ start: extent.start, end: extent.end, allDay: !extent.start.includes("T") } as DatedItem));
  return { start: new Date(Math.min(...spans.map((x) => +x.start))), end: new Date(Math.max(...spans.map((x) => +x.end))) };
}

type Window = { items: DatedItem[]; links: TimelineData["links"]; cursor: string | null };
const windowOf = (d: TimelineData): Window => ({ items: d.items, links: d.links, cursor: d.nextCursor });
/** A later page after the rows already held: new rows below (a row already held keeps its place), and the arrows whose two ends are both held. */
export function appendPage(w: Window, page: TimelineData): Window {
  const held = new Set(w.items.map((i) => i.id));
  const items = [...w.items, ...page.items.filter((i) => !held.has(i.id))];
  const ids = new Set(items.map((i) => i.id));
  const key = (l: { from: Id; to: Id }) => `${l.from}>${l.to}`;
  const seen = new Set(w.links.map(key));
  const links = [...w.links, ...page.links.filter((l) => ids.has(l.from) && ids.has(l.to) && !seen.has(key(l)))];
  return { items, links, cursor: page.nextCursor };
}
/** Server edge (from waits for to) → engine link (source = to, target = from). */
const toLinks = (links: TimelineData["links"]): GanttLink[] => links.map((l) => ({ source: l.to, target: l.from, ...(l.type ? { type: l.type } : {}) }));

export function TimelineView({ data, filter, board, onChanged, canConfigure, checkboxes = [], canEdit, onOpen, move, setDependency, loadMore, queryKey = "", engine }: Props) {
  const fields: DatedFields = { start: data.startField, end: data.endField };
  const [win, setWin] = useState<Window>(() => windowOf(data));
  const winRef = useRef(win);
  winRef.current = win;
  const generation = useRef(0);
  const loading = useRef(false);
  // A key press can scroll the chart after a page lands and before it is given that page: a near end then is the
  // end of the rows it held before, and the next page isn't due.
  const drawn = useRef(0);
  const seenData = useRef({ data, queryKey });
  useEffect(() => {
    if (seenData.current.data === data) return;
    const sameQuery = seenData.current.queryKey === queryKey;
    seenData.current = { data, queryKey };
    const gen = ++generation.current;
    loading.current = false;
    const had = winRef.current.items.length;
    // A re-read of the same view (a live change) reads again as far as the chart had loaded, then swaps
    // everything in at once, so the rows on screen stay put; anything else starts from the new first page.
    if (!sameQuery || !loadMore || !data.nextCursor || had <= data.items.length) return void setWin(windowOf(data));
    void loadMore(data.nextCursor, Math.min(TIMELINE_CAP, had) - data.items.length).then((more) => {
      if (gen === generation.current) setWin(more ? appendPage(windowOf(data), more) : windowOf(data));
    });
  }, [data, queryKey, loadMore]);
  const loadNext = useCallback(async () => {
    const w = winRef.current;
    if (loading.current || drawn.current < w.items.length || !w.cursor || !loadMore || w.items.length >= TIMELINE_CAP) return;
    loading.current = true;
    const gen = generation.current;
    const more = await loadMore(w.cursor, Math.min(TIMELINE_PAGE, TIMELINE_CAP - w.items.length));
    if (gen !== generation.current) return; // the rows were re-read meanwhile
    loading.current = false;
    if (!more) return void toast("Couldn't load more of the timeline.", { tone: "danger" });
    setWin((cur) => (cur.cursor === w.cursor ? appendPage(cur, more) : cur));
  }, [loadMore]);
  const [settings, setSettings] = useState(false);
  const [preview, setPreview] = useState<{ plan: ReschedulePlan; finish: (ok: boolean) => void } | null>(null);
  const pending = useRef(false);
  const shift: MoveDates = async (recordId, expectedVersion, set) => {
    if (!board || !data.schedule?.auto) return move(recordId, expectedVersion, set);
    if (pending.current) return { error: "Finish the open move first." };
    pending.current = true;
    try {
      const input = { board, recordId, expectedVersion, set };
      const { data: plan, error } = await attempt(previewScheduleAction(input));
      if (!plan) return { error };
      const confirmed = await new Promise<boolean>((finish) => setPreview({ plan, finish }));
      setPreview(null);
      if (!confirmed) return { error: "" };
      const reply = await attempt(applyScheduleAction({ ...input, signature: plan.signature }));
      onChanged?.();
      return reply;
    } finally { pending.current = false; }
  };
  const { items, moveTo } = useDatedItems(win.items, fields, shift);
  const [compare, setCompare] = useState(false);
  const [critical, setCritical] = useState(false);
  const [analysis, setAnalysis] = useState<Comparison>();
  const [saving, setSaving] = useState(false);
  const inspect = useCallback((save: boolean) => attempt(compareTimelineAction({
    board, start: data.startField.key, end: data.endField?.key ?? null, dependency: data.dependencyField?.key ?? null,
    save, compare, critical,
  })), [board, data, compare, critical]);
  useEffect(() => {
    setAnalysis(undefined);
    if (!board || !(compare || critical)) return;
    let cancelled = false;
    void inspect(false).then((reply) => {
      if (cancelled) return;
      if (reply.data) setAnalysis(reply.data);
      else toast(reply.error ?? "Couldn’t load the timeline.", { tone: "danger" });
    });
    return () => { cancelled = true; };
  }, [inspect, board, compare, critical, win]);
  async function saveBaseline() {
    setSaving(true);
    try {
      const reply = await inspect(true);
      if (reply.data) {
        setAnalysis(reply.data);
        setCompare(true);
        toast("Saved your baseline.");
      } else toast(reply.error ?? "Couldn’t save your baseline.", { tone: "danger" });
    } finally { setSaving(false); }
  }
  // The board watches its first page; the rows loaded since are watched here, so one that stops being readable
  // is still `revoked`.
  useLive({}, useMemo(() => win.items.slice(data.items.length).map((i) => i.id), [win.items, data.items.length]));
  const [links, setLinks] = useState(win.links);
  useEffect(() => { setLinks(win.links); }, [win.links]);
  const marked = useMemo(() => {
    const path = new Set(analysis?.critical);
    const baseline = new Map(analysis?.baseline.map((x) => [x.id, x.dates]));
    return items.map((i) => {
      const dates = baseline.get(i.id);
      const comparison = !analysis?.savedAt ? undefined : !dates ? "Added" as const : dates.start !== i.start || dates.end !== i.end ? "Moved" as const : undefined;
      return { ...i, critical: path.has(i.id), baseline: dates ? spanOf({ ...i, ...dates }) : undefined, comparison };
    });
  }, [analysis, items]);
  const range = useMemo(() => {
    if (!data.extent && !analysis?.savedAt) return null;
    const axis = axisRange(items, data.extent);
    if (axis) for (const i of marked) {
      if (i.baseline && i.baseline.start < axis.start) axis.start = i.baseline.start;
      if (i.baseline && i.baseline.end > axis.end) axis.end = i.baseline.end;
    }
    return axis;
  }, [items, marked, data.extent, analysis]);
  const truncated = win.items.length >= TIMELINE_CAP && !!win.cursor;
  const dep = data.dependencyField;
  const host = useRef<HTMLDivElement>(null);
  const handle = useRef<TimelineHandle | null>(null);
  // The date fields too, so a drag after the view's settings changed writes the fields it shows now.
  const live = useRef({ items: marked, links, onOpen, moveTo, range, loadNext, fields });
  live.current = { items: marked, links, onOpen, moveTo, range, loadNext, fields };
  const [announce, setAnnounce] = useState("");
  // The zoom the view is saved to open on, else one chosen from its span.
  const [zoom, setZoom] = useState<TimelineZoom>(() => data.zoom ?? defaultZoom(data.items, data.extent));
  useEffect(() => { if (data.zoom) { setZoom(data.zoom); handle.current?.setZoom(data.zoom); } }, [data.zoom]);
  const none = data.groupField ? `No ${data.groupField.name.toLowerCase()}` : "No stage";
  const none$ = useRef(none);
  none$.current = none;
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);

  async function link(recordId: Id, targetId: Id, linked: boolean, type?: DepType, lag?: number) {
    if (!dep) return;
    const typed = dep.type === "dependency" && type ? { type, lag: lag ?? 0 } : {};
    const res = await setDependency({ recordId, field: dep.key, targetId, linked, ...typed });
    if (!res.ok) return void toast(res.error ?? "That dependency wasn't saved.", { tone: "danger" });
    const name = (id: Id) => live.current.items.find((i) => i.id === id)?.displayId ?? "";
    setLinks((ls) => (linked
      ? [...ls.filter((l) => !(l.from === recordId && l.to === targetId)), { from: recordId, to: targetId, ...typed }]
      : ls.filter((l) => !(l.from === recordId && l.to === targetId))));
    setAnnounce(linked ? `${name(recordId)} now waits for ${name(targetId)}.` : `${name(recordId)} no longer waits for ${name(targetId)}.`);
  }
  const liveLink = useRef(link);
  liveLink.current = link;

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    void (engine ? Promise.resolve(engine) : loadTimelineEngine()).then((eng) => {
      if (cancelled || !host.current) return;
      handle.current = eng.mount(host.current, {
        tasks: toTasks(live.current.items, none$.current), links: toLinks(live.current.links), zoom, range: live.current.range,
        onNearEnd: () => void live.current.loadNext(),
        readOnly: !canEdit, linksEditable: canEdit && !!dep,
        onOpen: (id) => live.current.onOpen(id),
        onChange: (id, start, end) => {
          const item = live.current.items.find((i) => i.id === id);
          // Either way the items change and the effect below re-sets the chart: to the new span, or back.
          if (item) void live.current.moveTo(id, valuesForSpan(live.current.fields, item, start, end));
        },
        onLink: (source, target, type) => void liveLink.current(target, source, true, type),
        onUnlink: (source, target) => void liveLink.current(target, source, false),
      });
      drawn.current = live.current.items.length;
      setReady(true);
    }).catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; handle.current?.destroy(); handle.current = null; };
  }, [engine, tries]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!handle.current) return;
    handle.current.set(toTasks(marked, none), toLinks(links), range);
    drawn.current = items.length;
  }, [items, marked, links, range, none]);

  async function onKeyDownCapture(e: KeyboardEvent<HTMLDivElement>) {
    const id = (e.target as HTMLElement).closest<HTMLElement>("[data-task-id]")?.dataset.taskId ?? handle.current?.activeTaskId();
    const item = id && items.find((i) => i.id === id);
    if (!item) return;
    // Enter opens the record whatever the engine's own key state (it would open its lightbox).
    if (e.key === "Enter" && !e.altKey && !e.ctrlKey && !e.metaKey) { e.preventDefault(); e.stopPropagation(); onOpen(item.id); return; }
    const days = shiftFromKey(e);
    if (!days || !canEdit) return;
    e.preventDefault();
    e.stopPropagation();
    if (await moveTo(item.id, shiftValues(fields, item, days))) setAnnounce(`${item.displayId} moved ${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"} ${days > 0 ? "later" : "earlier"}.`);
  }

  const byId = new Map(items.map((i) => [i.id, i]));
  return (
    <section className="wl-timeline" aria-label={`Timeline by ${data.startField.name}`}>
      <p className="fx-sr-only" id="wl-timeline-help">{HELP}</p>
      {truncated && <Alert className="sx-view-note" tone="warning" size="sm">This board has more dated records than a timeline shows at once. Narrow the filter to see them all.</Alert>}
      {items.length === 0 && (filter ? <NoMatch filter={filter} what=" on the timeline" /> :
        <EmptyState icon={ChartGantt} title="Nothing on the timeline yet" hint={`A record shows here once it has a ${data.startField.name.toLowerCase()}. Set one in the table or on the record.`} />
      )}
      {items.length > 0 && (
        <div className="sx-cal-bar">
          <button type="button" className="fx-btn fx-btn-sm" onClick={() => handle.current?.today()}>Today</button>
          <Segmented size="sm" label="Zoom" value={zoom} options={ZOOMS} onValueChange={(z) => { setZoom(z as TimelineZoom); handle.current?.setZoom(z as TimelineZoom); }} />
          {board && <>
            {dep?.type === "dependency" && <button type="button" className="fx-btn fx-btn-sm" aria-pressed={critical} onClick={() => setCritical(!critical)}>Critical path</button>}
            <button type="button" className="fx-btn fx-btn-sm" aria-pressed={compare} onClick={() => setCompare(!compare)}>Compare baseline</button>
            <button type="button" className="fx-btn fx-btn-sm" disabled={saving} onClick={() => void saveBaseline()} title="Replace your personal baseline for these fields">{saving ? "Saving…" : "Save baseline"}</button>
            {canConfigure && dep?.type === "dependency" && data.startField.type !== "datetime" && data.schedule &&
              <button type="button" className="fx-btn fx-btn-sm" onClick={() => setSettings(true)}>Scheduling · {data.schedule.auto ? "Auto" : "Manual"}</button>}
          </>}
        </div>
      )}
      {preview && <SchedulePreview {...preview} />}
      {settings && board && <Scheduling data={data} board={board} checkboxes={checkboxes} close={() => setSettings(false)} />}
      {critical && <p className="sx-panel-note" role="status">{analysis ? analysis.critical.length + " critical tasks across this board. A delay on these tasks delays the finish." : "Checking the critical path…"}</p>}
      {compare && <p className="sx-panel-note" role="status">{!analysis ? "Checking baseline…" : !analysis.savedAt ? "Save a baseline to compare dates." :
        "Thin bars show your baseline from " + formatDate(analysis.savedAt) + "."}
        {analysis?.removed.map((r) => <span key={r.displayId}> Removed · {r.displayId} {r.title}</span>)}</p>}
      <div className="sx-engine-frame">
        <div ref={host} className="wl-timeline-host" hidden={items.length === 0} aria-describedby="wl-timeline-help" onKeyDownCapture={(e) => void onKeyDownCapture(e)} />
        {items.length > 0 && (failed ? <EngineFailed what="timeline" onRetry={() => setTries((n) => n + 1)} /> : !ready && <EngineWait kind="timeline" />)}
      </div>
      {dep && (
        <Dependencies fieldName={dep.name} items={items} links={links} byId={byId} canEdit={canEdit}
          typed={dep.type === "dependency"} onAdd={(from, to, type, lag) => void link(from, to, true, type, lag)} onRemove={(from, to) => void link(from, to, false)} />
      )}
      <p className="fx-sr-only" aria-live="polite">{announce}</p>
    </section>
  );
}

/** The keyboard's way to add and remove arrows. */
function Dependencies({ fieldName, typed, items, links, byId, canEdit, onAdd, onRemove }: {
  fieldName: string; items: DatedItem[]; links: TimelineData["links"]; byId: Map<Id, DatedItem>; canEdit: boolean;
  typed: boolean; onAdd: (from: Id, to: Id, type?: DepType, lag?: number) => void; onRemove: (from: Id, to: Id) => void;
}) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [type, setType] = useState<DepType>("fs");
  const [lag, setLag] = useState("0");
  const existing = links.find((l) => l.from === from && l.to === to);
  const label = (id: Id) => { const i = byId.get(id); return i ? `${i.displayId} ${i.title}` : ""; };
  const options = (except?: Id) => items.filter((i) => i.id !== except).map((i) => ({ id: i.id, label: `${i.displayId} ${i.title}` }));
  return (
    <details className="wl-deps">
      <summary>{fieldName} ({links.length})</summary>
      {links.length > 0 && (
        <ul aria-label={fieldName} className="wl-deps-list">
          {links.map((l) => (
            <li key={`${l.from}>${l.to}`}>
              <span className="wl-deps-text">{label(l.from)} waits for {label(l.to)}
                {typed && <span className="wl-deps-word"> · {DEP_TYPE_NAMES[l.type ?? "fs"]}{!!l.lag && " · " + (l.lag > 0 ? "+" : "") + l.lag + (Math.abs(l.lag) === 1 ? " working day" : " working days")}</span>}</span>
              {canEdit && typed && <button type="button" className="fx-btn fx-btn-sm" onClick={() => { setFrom(l.from); setTo(l.to); setType(l.type ?? "fs"); setLag(String(l.lag ?? 0)); }}>Edit</button>}
              {canEdit && <button type="button" className="sx-icon-btn sx-icon-btn-xs" onClick={() => onRemove(l.from, l.to)}
                aria-label={`Remove: ${label(l.from)} waits for ${label(l.to)}`} title="Remove"><X aria-hidden /></button>}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <form className="wl-deps-add" onSubmit={(e) => { e.preventDefault(); if (from && to && from !== to) { const edit = typed && (existing || type !== "fs" || Number(lag) !== 0); onAdd(from, to, edit ? type : undefined, edit ? Number(lag) : undefined); setFrom(""); setTo(""); setType("fs"); setLag("0"); } }}>
          <Select label="Record that waits" placeholder="Record…" value={from} onChange={setFrom} options={options()} />
          <span className="wl-deps-word">waits for</span>
          <Select label="Record it waits for" placeholder="Record…" value={to} onChange={setTo} options={options(from)} />
          {typed && <>
            <Select label="Dependency type" value={type} onChange={(v) => setType(v as DepType)} options={DEP_TYPES.map((id) => ({ id, label: DEP_TYPE_NAMES[id] }))} />
            <label className="sx-field-label">Lag in working days<input className="fx-input sx-gt-lag" required type="number" step={1} min={-LAG_MAX} max={LAG_MAX} value={lag} onChange={(e) => setLag(e.target.value)} /></label>
          </>}
          <button type="submit" className="fx-btn fx-btn-sm" disabled={!from || !to || from === to}>{existing ? "Update" : "Add"}</button>
        </form>
      )}
    </details>
  );
}
