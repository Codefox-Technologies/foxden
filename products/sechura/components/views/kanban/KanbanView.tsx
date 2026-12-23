"use client";

import { useDraggedBy } from "@/lib/ui/presence";
import { Dragging } from "@/components/live/Presence";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLive } from "@/lib/ui/live";
import { groupAt, keepLoaded, withTail } from "@/lib/ui/board-live";
import { draggable, dropTargetForElements, monitorForElements } from "@atlaskit/pragmatic-drag-and-drop/adapter/element-adapter";
import { ArrowDown, ArrowDownToLine, ArrowRightLeft, ArrowUp, ArrowUpToLine, ChevronsRightLeft, EyeOff, ListRestart, Plus } from "lucide-react";
import type { FieldDef, Id, ObjectTypeDef, RecordRow, StageDef } from "@/lib/core/types";
import type { Person, TeamRef } from "@/lib/ui/directory";
import type { RowResult } from "@/lib/ui/record-actions";
import { dropFrom, moveCard, placeCard, placeRow, type Col } from "@/lib/ui/kanban-model";
import type { Place } from "@/lib/core/records/rank";
import { placeAt, stepPlace } from "@/lib/ui/manual-order";
import { answered, patchRow, settle as settleRow } from "@/lib/ui/optimistic";
import { resolveColumns } from "@/components/views/table/columns";
import { AddStageColumn, KanbanStageMenu, useStageOrder } from "@/components/views/configure/KanbanStage";
import { liftPreview, scrollWhileDragging } from "@/components/dnd/drag";
import { useSortable } from "@/components/dnd/sortable";
import { moved } from "@/lib/ui/sortable";
import { isLinkCell } from "@/lib/ui/link-chips";
import { ColourDot } from "@/components/fields/ColourDot";
import { ICON_SM } from "@/components/ui/icons";
import { MenuItem } from "@/packages/brand/react/Popover";
import { LazyMenu } from "@/components/views/configure/Lazy";
import { asStrings, usePreference } from "@/components/shell/preferences";
import type { CoverFit } from "@/lib/core/views/types";
import type { Cover } from "@/lib/ui/covers";
import { CardCover } from "@/components/views/gallery/Cover";
import { toast } from "@/packages/brand/react/Toaster";
import { CARD_ACTS, CardField } from "./CardField";
import type { LinkApi } from "@/components/fields/LinkPicker";
import { HScrollBar } from "../HScrollBar";
import { defaultPlural } from "@/lib/core/roles";
import { nounsOf } from "@/lib/core/roles";

/**
 * Pragmatic drag and drop has no keyboard path, so every card also carries a "Move to…" menu. A refused move
 * snaps the card back and says why. Without a sort of its own, a column is in the board's manual order (the
 * table's), and a card lands where it was let go; with a sort, it lands where the sort puts it.
 */
export interface KanbanColumnData { stage: StageDef | null; count: number; rows: RecordRow[]; nextCursor: string | null }

type Props = {
  defs: ObjectTypeDef; field: FieldDef; columns: KanbanColumnData[]; cardFields: readonly string[];
  people: readonly Person[]; teams: readonly TeamRef[]; canEdit: boolean;
  onOpen: (id: Id) => void;
  move: (recordId: Id, stageKey: string, expectedVersion: number) => Promise<RowResult>;
  loadMore?: (stageId: Id | null, cursor: string, want?: number) => Promise<{ rows: RecordRow[]; nextCursor: string | null; covers?: Record<Id, Cover> } | null>;
  /** What the columns were read for: a re-read of the same keeps the cards loaded past each column's first page. */
  queryKey?: string;
  /** A search or filter is on (an empty column says nothing matches, rather than nothing exists). */
  filtered?: boolean;
  /** Does a moved card land at the top (the default newest-first order)? */
  landsOnTop?: boolean;
  onAdd?: (stageKey: string, title: string) => Promise<RecordRow | null>;
  /** Covers by record id; absent when the view has no cover field. */
  covers?: Record<Id, Cover>;
  coverFit?: CoverFit;
  /** Without it the card's values only show. */
  save?: (recordId: Id, column: string, value: unknown, expectedVersion: number) => Promise<RowResult>;
  fold?: { key: string; value: string[] | undefined };
  linkApi?: LinkApi;
  /** For the item card's previous and next. */
  onNav?: (nav: KanbanNav) => void;
  /**
   * With `stage`, the card's status changes in the same command. Without `place`, or under a sort (`landsOnTop`
   * false), cards only change column.
   */
  place?: (recordId: Id, place: Place, stage: string | undefined, expectedVersion: number) => Promise<RowResult>;
  onClearSort?: () => void;
  onHideStage?: (stageKey: string) => void;
  hiddenStages?: ReadonlyArray<{ key: string; label: string }>;
  onShowHidden?: () => void;
};

/** The kanban's order (column by column) and the step past a column's loaded cards. */
export interface KanbanNav { order: Id[]; has: (id: Id) => boolean; load: (id: Id) => Promise<Id | null> }

export interface CardLane { key: unknown; options: Array<{ key: unknown; label: string }>; onMove: (recordId: Id, laneKey: unknown) => void }

export type KanbanProps = Props;

const plural = (n: number) => `${n} record${n === 1 ? "" : "s"}`;
const stageIdOf = (c: Col) => c.stage?.id ?? null;
const SETTLE_MS = 420;
const SLOT_MIN = 64;

export function Composer({ noun, label, onAdd, onClose: shut }: { noun: string; label: string; onAdd: (title: string) => Promise<boolean>; onClose: () => void }) {
  const [title, setTitle] = useState("");
  // Closed with Escape (or emptied), focus goes back to the button that opened it, which is drawn again as the
  // box goes; a click elsewhere keeps its own focus.
  const opener = useRef<{ column: Element | null; foot: boolean } | null>(null);
  if (opener.current === null && typeof document !== "undefined") {
    const at = document.activeElement;
    opener.current = { column: at?.closest(".wl-column") ?? null, foot: !!at?.closest(".sx-column-foot") };
  }
  const onClose = () => {
    const back = opener.current;
    shut();
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      back?.column?.querySelector<HTMLElement>(back.foot ? ".sx-column-foot .sx-add-btn" : ".sx-column-add")?.focus();
    });
  };
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  async function submit(close = false) {
    const t = title.trim();
    if (!t) return onClose();
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    const ok = await onAdd(t);
    sending.current = false;
    setBusy(false);
    if (ok) { setTitle(""); if (close) onClose(); }
  }
  return (
    <form className="sx-cardnew" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <textarea className="sx-cardnew-input" aria-label={label} placeholder={`${noun[0]!.toUpperCase()}${noun.slice(1)} title`} autoFocus rows={2}
        readOnly={busy} value={title} maxLength={500} onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") { e.preventDefault(); onClose(); }
          if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void submit(); }
        }}
        onBlur={(e) => { if (!e.currentTarget.form?.contains(e.relatedTarget as Node | null)) void submit(true); }} />
      <div className="sx-cardnew-foot">
        <span className="sx-cardnew-hint">Enter adds, Esc cancels</span>
        <button type="submit" className="fx-btn fx-btn-primary fx-btn-xs" disabled={busy || !title.trim()}>Add</button>
      </div>
    </form>
  );
}

export function ColumnEmpty({ filtered, noun, nouns = defaultPlural(noun), canAdd }: { filtered: boolean; noun: string; nouns?: string; canAdd: boolean }) {
  return (
    <div className="sx-column-empty">
      <span className="sx-column-empty-mark" aria-hidden />
      <p>{filtered ? "Nothing here matches" : `No ${nouns} here yet`}</p>
      {!filtered && canAdd && <small>Drag a card here, or add one.</small>}
    </div>
  );
}

function Column({ col, canEdit, landsOnTop, ordering, takesOwn, noun, nouns, filtered, onAdd, onMore, children, menu, folded, onFold, sortable, handle }: {
  col: Col; canEdit: boolean; landsOnTop: boolean; noun: string; nouns: string; filtered: boolean;
  /** `takesOwn`: a card of this column may be let go in it. */
  ordering: boolean; takesOwn: boolean;
  onAdd?: (title: string) => Promise<boolean>; onMore?: () => void; children: ReactNode;
  menu?: ReactNode;
  folded: boolean; onFold: () => void;
  sortable?: ReturnType<ReturnType<typeof useSortable>["item"]>; handle?: (el: HTMLElement | null) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  /** The dragged card's height while it is over another column (its slot), or null. */
  const [over, setOver] = useState<number | null>(null);
  /** Px into the body, or null. */
  const [line, setLine] = useState<number | null>(null);
  const [composing, setComposing] = useState(false);
  const stageKey = col.stage?.key ?? null;
  const latest = useRef({ ordering });
  latest.current = { ordering };
  useEffect(() => {
    if (!ref.current || !canEdit || stageKey === null) return; // "No stage" takes no drops
    /** Both null where the card already stands. */
    const landing = (y: number, dragged: string): { at: number | null; line: number | null } => {
      const b = body.current;
      if (!b) return { at: null, line: null };
      const all = [...b.querySelectorAll<HTMLElement>(":scope > article.wl-card")];
      const own = all.findIndex((c) => c.dataset.record === dragged);
      const cards = all.filter((c) => c.dataset.record !== dragged);
      let at = cards.findIndex((c) => { const r = c.getBoundingClientRect(); return y < r.top + r.height / 2; });
      if (at < 0) at = cards.length;
      if (own >= 0 && at === own) return { at: null, line: null };
      const gap = 5; // half the column's gap between cards
      const lineAt = cards[at] ? cards[at]!.offsetTop - gap : cards.length ? cards[cards.length - 1]!.offsetTop + cards[cards.length - 1]!.offsetHeight + gap : gap;
      return { at, line: lineAt };
    };
    const track = (source: { data: Record<string | symbol, unknown> }, y: number) => {
      if (!latest.current.ordering) return;
      const l = landing(y, String(source.data.recordId));
      setLine(l.line);
    };
    return dropTargetForElements({
      element: ref.current,
      getData: ({ input, source }) => (latest.current.ordering
        ? { kind: "wl-column", stageKey, at: landing(input.clientY, String(source.data.recordId)).at }
        : { kind: "wl-column", stageKey }),
      canDrop: ({ source }) => source.data.kind === "wl-card" && (source.data.stageKey !== stageKey || takesOwn),
      onDragEnter: ({ source, location }) => {
        if (source.data.stageKey !== stageKey) setOver(Math.max(SLOT_MIN, Number(source.data.height) || 0));
        track(source, location.current.input.clientY);
      },
      onDrag: ({ source, location }) => track(source, location.current.input.clientY),
      onDragLeave: () => { setOver(null); setLine(null); },
      onDrop: () => { setOver(null); setLine(null); },
    });
  }, [canEdit, stageKey, takesOwn]);
  useEffect(() => {
    const b = body.current;
    if (!b || !canEdit) return;
    return scrollWhileDragging(b, ["wl-card"], "vertical");
  }, [canEdit, folded]);
  // The next page loads as "Show more" scrolls into the column (it stays as the button that does the same).
  const moreRef = useRef<HTMLButtonElement>(null);
  const moreFn = useRef(onMore);
  moreFn.current = onMore;
  const hasMore = !!onMore;
  useEffect(() => {
    const el = moreRef.current, root = body.current;
    if (!hasMore || !el || !root || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) moreFn.current?.(); }, { root, rootMargin: "240px" });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, col.rows.length, folded]);
  const label = col.stage?.label ?? "No stage";
  const count = col.count.toLocaleString("en-GB");
  const canAdd = !!onAdd && stageKey !== null;
  const compose = () => { setComposing(true); body.current?.scrollTo({ top: 0, behavior: "smooth" }); };
  return (
    <section ref={(el) => { ref.current = el; sortable?.ref(el); }} style={sortable?.style} data-sort={sortable?.["data-sort"]}
      className="wl-column" data-over={over !== null} data-folded={folded || undefined} aria-label={`${label}, ${plural(col.count)}`}
      data-stage={stageKey ?? ""} data-colour={col.stage?.colour ?? "grey"}>
      {folded ? (
        <button type="button" className="sx-column-unfold" aria-expanded="false" aria-label={`Expand ${label}`} title={`Expand ${label}`} onClick={onFold}>
          <span className="sx-column-count fx-num" aria-hidden="true">{count}</span>
          <span className="sx-column-name">{label}</span>
        </button>
      ) : (
        <>
          <header ref={handle} className="wl-column-head" data-drags={handle ? "" : undefined}>
            <span className="sx-column-name" title={label}>{label}</span>
            <span className="sx-column-count fx-num" aria-hidden="true">{count}</span>
            <span className="sx-column-tools">
              {menu}
              <button type="button" className="sx-column-tool" aria-expanded="true" aria-label={`Collapse ${label}`} title="Collapse" onClick={onFold}>
                <ChevronsRightLeft {...ICON_SM} aria-hidden />
              </button>
              {canAdd && (
                <button type="button" className="sx-column-tool sx-column-add" aria-label={`New ${noun} at the top of ${label}`} title={`New ${noun}`} onClick={compose}>
                  <Plus size={16} strokeWidth={2} aria-hidden />
                </button>
              )}
            </span>
          </header>
          <div ref={body} className="wl-column-body">
            {composing && canAdd && <Composer noun={noun} label={`New ${noun} in ${label}`} onAdd={onAdd!} onClose={() => setComposing(false)} />}
            {over !== null && landsOnTop && !ordering && <div className="sx-drop-slot" style={{ height: over }} aria-hidden="true" />}
            {line !== null && ordering && <div className="sx-card-drop" aria-hidden="true" style={{ top: line - 2, left: 10, right: 10 }} />}
            {children}
            {col.rows.length === 0 && !composing && over === null && <ColumnEmpty filtered={filtered} noun={noun} nouns={nouns} canAdd={canAdd && canEdit} />}
            {onMore && <button ref={moreRef} type="button" className="fx-btn fx-btn-ghost fx-btn-sm sx-column-more" onClick={onMore}>Show more ({(col.count - col.rows.length).toLocaleString("en-GB")} left)</button>}
          </div>
          {canAdd && !composing && (
            <div className="sx-column-foot">
              <button type="button" className="sx-add-btn" onClick={compose}><Plus {...ICON_SM} aria-hidden />Add {noun}</button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

// A card shows what's set when it can't be edited: an empty field is noise at card size (the drawer lists them all).
const isSet = (v: unknown) => v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && v.length === 0) && !(isLinkCell(v) && v.total === 0);

export function Card({ row, props, stages, settling, onMove, lane, onCommit, onRow, order, onStep }: {
  row: RecordRow; props: Props; stages: StageDef[]; settling: boolean; onMove: (id: Id, s: StageDef) => void; lane?: CardLane;
  onCommit?: (recordId: Id, column: string, value: unknown) => void;
  onRow?: (row: RecordRow) => void;
  /** "sorted": the view's sort holds the order, so a card can't be moved by hand. */
  order?: { up: boolean; down: boolean; bottom: boolean } | "sorted" | null;
  onStep?: (id: Id, how: "up" | "down" | "top" | "bottom") => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const [dragging, setDragging] = useState(false);
  const remoteDrag = useDraggedBy(row.id);
  const current = row.values[props.field.key];
  useEffect(() => {
    if (!ref.current || !props.canEdit) return;
    const el = ref.current;
    return draggable({
      element: el,
      // A value being edited keeps its pointer (selecting text in its box is not a drag).
      canDrag: () => !el.querySelector("[data-cf-editing]"),
      getInitialData: () => ({ kind: "wl-card", recordId: row.id, stageKey: current ?? null, height: el.offsetHeight, ...(lane ? { laneKey: JSON.stringify(lane.key ?? null) } : {}) }),
      // The lifted card: a clone, tilted and shadowed, held where the pointer took it (the drag grammar's lift).
      onGenerateDragPreview: ({ nativeSetDragImage, location }) => liftPreview({ nativeSetDragImage, source: el, input: location.current.input, tilt: 3 }),
      onDragStart: () => setDragging(true),
      onDrop: () => setDragging(false),
    });
  }, [props.canEdit, row.id, current, lane?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const editable = props.canEdit && !!onCommit;
  const fields = resolveColumns(props.defs, props.cardFields)
    .filter((c) => c.field && c.field.key !== props.field.key && (editable || isSet(row.values[c.key])));
  return (
    <article ref={ref} className="wl-card" data-remote-drag={remoteDrag ? "" : undefined} data-dragging={dragging} data-settle={settling ? "" : undefined} data-record={row.id}
      onClick={(e) => { if (!(e.target as HTMLElement).closest(CARD_ACTS)) props.onOpen(row.id); }}>
      {dragging && <Dragging record={row.id} />}
      {remoteDrag && <span className="sx-panel-note">{remoteDrag.name} is moving this card</span>}
      {props.covers?.[row.id] && <CardCover cover={props.covers[row.id]!} size="s" fit={props.coverFit ?? "crop"} />}
      <div className="sx-card-top">
        {/* A title past three lines is cut: the whole of it shows on hover. */}
        <button type="button" className="wl-card-title" title={row.title.length > 80 ? row.title : undefined} onClick={() => props.onOpen(row.id)}>{row.title}</button>
        {props.canEdit && (
          // Mounts its menu only when opened: a board draws hundreds of cards, and a closed menu root each is paint time.
          <LazyMenu className="sx-card-move" label={`Move ${row.displayId} to…`} title="Move to…" icon={<ArrowRightLeft {...ICON_SM} aria-hidden />} align="end">
            {stages.filter((s) => s.key !== current).map((s) => (
              <MenuItem key={s.id} onSelect={() => onMove(row.id, s)}><ColourDot colour={s.colour} /> {s.label}</MenuItem>
            ))}
            {lane?.options.filter((o) => JSON.stringify(o.key ?? null) !== JSON.stringify(lane.key ?? null)).map((o) => (
              <MenuItem key={`lane:${JSON.stringify(o.key)}`} onSelect={() => lane.onMove(row.id, o.key)}>Lane: {o.label}</MenuItem>
            ))}
            {order === "sorted" ? <>
              <div className="sx-menu-label" role="presentation">Sorted: cards follow the sort</div>
              <MenuItem onSelect={() => props.onClearSort?.()}><ListRestart {...ICON_SM} aria-hidden />Clear the sort to move cards by hand</MenuItem>
            </> : order && onStep && <>
              <div className="sx-menu-label" role="presentation">In this column</div>
              <MenuItem disabled={!order.up} onSelect={() => onStep(row.id, "up")}><ArrowUp {...ICON_SM} aria-hidden />Move up</MenuItem>
              <MenuItem disabled={!order.down} onSelect={() => onStep(row.id, "down")}><ArrowDown {...ICON_SM} aria-hidden />Move down</MenuItem>
              <MenuItem disabled={!order.up} onSelect={() => onStep(row.id, "top")}><ArrowUpToLine {...ICON_SM} aria-hidden />Move to the top</MenuItem>
              <MenuItem disabled={!order.bottom} onSelect={() => onStep(row.id, "bottom")}><ArrowDownToLine {...ICON_SM} aria-hidden />Move to the bottom</MenuItem>
            </>}
          </LazyMenu>
        )}
      </div>
      {fields.length > 0 && (
        <div className="sx-card-fields">
          {fields.map((c) => <CardField key={c.key} row={row} field={c.field!} defs={props.defs} people={props.people} teams={props.teams}
            canEdit={editable} onCommit={onCommit} onOpen={props.onOpen} linkApi={props.linkApi} onRow={onRow} />)}
        </div>
      )}
      <div className="sx-card-foot"><span className="wl-cell-id">{row.displayId}</span></div>
    </article>
  );
}

/** Kept on the server per person. */
export function useFolded(fold?: { key: string; value: string[] | undefined }) {
  const [list, setList] = usePreference<string[]>(fold?.key ?? null, fold?.value,
    { fallback: [], legacy: fold ? `sechura:kanban-${fold.key}` : undefined, parse: asStrings, empty: (v) => !v.length });
  const folded = useMemo<ReadonlySet<string>>(() => new Set(list), [list]);
  const toggle = (key: string) => {
    const next = new Set(folded);
    if (next.has(key)) next.delete(key); else next.add(key);
    setList([...next]);
  };
  return { folded, toggle };
}

function patchIn(cols: Col[], id: Id, fn: (r: RecordRow) => RecordRow): Col[] {
  return cols.map((c) => (c.rows.some((r) => r.id === id) ? { ...c, rows: c.rows.map((r) => (r.id === id ? fn(r) : r)) } : c));
}

export function KanbanView(props: Props) {
  const toCols = (cs: KanbanColumnData[]): Col[] => cs.map((c) => ({ stage: c.stage, count: c.count, rows: c.rows, nextCursor: c.nextCursor }));
  const [cols, setCols] = useState<Col[]>(() => toCols(props.columns));
  // Every card shown is watched, the pages loaded since included, so one that stops being readable is `revoked`
  // like a first-page card.
  useLive({}, useMemo(() => cols.flatMap((c) => c.rows.map((r) => r.id)), [cols]));
  const colsNow = useRef(cols);
  colsNow.current = cols;
  const readFor = useRef(props.queryKey);
  useEffect(() => {
    const fresh = toCols(props.columns);
    const kept = props.loadMore && readFor.current === props.queryKey ? keepLoaded(fresh, colsNow.current, stageIdOf) : { groups: fresh, tails: [] };
    readFor.current = props.queryKey;
    setCols(kept.groups);
    let live = true;
    for (const t of kept.tails) void props.loadMore!(t.key as Id | null, t.cursor!, t.want).then((page) => {
      if (!live || !page) return;
      setCols((cs) => cs.map((c) => (stageIdOf(c) !== t.key ? c : withTail(c, groupAt(fresh, stageIdOf, t.key), groupAt(kept.groups, stageIdOf, t.key), page))));
    });
    return () => { live = false; };
  }, [props.columns]); // eslint-disable-line react-hooks/exhaustive-deps
  const stages = cols.flatMap((c) => (c.stage ? [c.stage] : []));
  const fieldKey = props.field.key;
  const noun = props.defs.name.toLowerCase();
  const nouns = nounsOf(props.defs).many.toLowerCase();
  const { folded, toggle } = useFolded(props.fold);
  const [settling, setSettling] = useState<Id | null>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settle = (id: Id) => {
    setSettling(id);
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => setSettling(null), SETTLE_MS);
  };
  useEffect(() => () => { if (settleTimer.current) clearTimeout(settleTimer.current); }, []);

  /** Cards are put in order by hand: no sort of the view's own, and this person can place them. */
  const ordering = !!props.place && (props.landsOnTop ?? true);
  const sortedHint = () => toast("This view is sorted, so its cards follow the sort.", {
    tone: "info", ...(props.onClearSort ? { action: { label: "Clear the sort", onClick: props.onClearSort } } : {}),
  });

  async function moveTo(recordId: Id, stage: StageDef) {
    // Moved to a stage without a spot, it goes to that column's top.
    if (ordering) return place(recordId, stage, { to: "top" });
    const before = cols;
    const next = moveCard(before, recordId, stage.key, fieldKey);
    if (!next) return;
    setCols(next);
    settle(recordId);
    const version = before.flatMap((c) => c.rows).find((r) => r.id === recordId)!.version;
    const res = await props.move(recordId, stage.key, version);
    if (res.ok && res.data) return setCols((c) => placeRow(c, res.data!, fieldKey));
    setCols(res.current ? placeRow(before, res.current, fieldKey) : before);
    settle(recordId);
    toast(res.error ?? "Not moved. Try again.", { tone: res.code === "version_conflict" ? "info" : "danger" });
  }

  /** `stage` null: its own column. A refusal puts the card back where it was, with the reason. */
  async function place(recordId: Id, stage: StageDef | null, where: Place) {
    const before = rowsRef.current;
    const from = before.find((c) => c.rows.some((r) => r.id === recordId));
    const row = from?.rows.find((r) => r.id === recordId);
    if (!from || !row || !props.place) return;
    const to = stage && stage.key !== from.stage?.key ? stage : null;
    setCols(placeCard(before, to ? { ...row, values: { ...row.values, [fieldKey]: to.key } } : row, fieldKey, where));
    settle(recordId);
    const res = await props.place(recordId, where, to?.key, row.version);
    if (res.ok && res.data) return setCols((c) => placeCard(c, res.data!, fieldKey, where));
    setCols(res.current ? placeRow(before, res.current, fieldKey) : before);
    settle(recordId);
    toast(res.error ?? "Not moved. Try again.", { tone: res.code === "version_conflict" ? "info" : "danger" });
  }
  async function step(recordId: Id, how: "up" | "down" | "top" | "bottom") {
    const col = rowsRef.current.find((c) => c.rows.some((r) => r.id === recordId));
    if (!col) return;
    // The last card shown of a column with more to load goes below the next one, loaded first.
    if (how === "down" && col.rows.at(-1)?.id === recordId && col.nextCursor) {
      const next = (await more(col))[0];
      // Once the page drawn holds it (place reads the cards as they stand).
      if (next) requestAnimationFrame(() => void place(recordId, null, { after: next.id }));
      return;
    }
    const where = how === "top" || how === "bottom" ? { to: how } : stepPlace(col.rows, recordId, how === "up" ? -1 : 1);
    if (where) void place(recordId, null, where);
  }
  const orderOf = (col: Col, i: number): { up: boolean; down: boolean; bottom: boolean } | "sorted" | null =>
    !props.place || !props.canEdit ? null : !ordering ? "sorted"
      : { up: i > 0, down: i < col.rows.length - 1 || !!col.nextCursor, bottom: i < col.rows.length - 1 || !!col.nextCursor };

  const rowsRef = useRef(cols);
  rowsRef.current = cols;
  async function commit(recordId: Id, column: string, value: unknown) {
    const before = rowsRef.current.flatMap((c) => c.rows).find((r) => r.id === recordId);
    if (!before || !props.save) return;
    setCols((cs) => patchIn(cs, recordId, (r) => patchRow(r, column, value)));
    const res = await props.save(recordId, column, value, before.version);
    const s = settleRow(before, res);
    // Only a change of stage moves the card (as in the swimlanes); an owner or a date set on it stays put.
    setCols((cs) => {
      const now = cs.flatMap((c) => c.rows).find((r) => r.id === recordId);
      const row = now && answered(now, before, column, res);
      return !row ? cs : column === fieldKey ? placeRow(cs, row, fieldKey) : patchIn(cs, recordId, () => row);
    });
    if (s.toast) toast(s.toast.message, { tone: s.toast.tone, ...(s.retry ? { action: { label: "Apply mine again", onClick: () => void commit(recordId, column, value) } } : {}) });
  }

  const [moreCovers, setMoreCovers] = useState<Record<Id, Cover>>({});
  const cardProps = useMemo(() => (props.covers ? { ...props, covers: { ...props.covers, ...moreCovers } } : props), [props, moreCovers]);

  const paging = useRef(new Set<string>());
  async function more(col: Col): Promise<RecordRow[]> {
    const key = col.stage?.id ?? "~none";
    if (!props.loadMore || !col.nextCursor || paging.current.has(key)) return [];
    paging.current.add(key);
    const page = await props.loadMore(col.stage?.id ?? null, col.nextCursor).finally(() => paging.current.delete(key));
    if (!page) return [];
    if (page.covers) setMoreCovers((c) => ({ ...c, ...page.covers }));
    const added = page.rows.filter((r) => !col.rows.some((x) => x.id === r.id));
    setCols((cs) => cs.map((c) => (c.stage?.id === col.stage?.id
      ? { ...c, rows: [...c.rows, ...page.rows.filter((r) => !c.rows.some((x) => x.id === r.id))], nextCursor: page.nextCursor } : c)));
    return added;
  }
  // The open item card walks the cards as they stand now (moved, added, paged in).
  const onNav = useRef(props.onNav);
  onNav.current = props.onNav;
  const moreRef = useRef(more);
  moreRef.current = more;
  // Told only when the walk itself changes: `cols` is a new array on every render while a write to it waits its turn, and
  // telling the board of each one renders both again without end.
  const walk = JSON.stringify(cols.map((c) => [c.rows.map((r) => r.id), !!c.nextCursor]));
  useEffect(() => {
    const lastOf = (id: Id) => colsNow.current.find((c) => c.rows.at(-1)?.id === id && !!c.nextCursor);
    onNav.current?.({
      order: colsNow.current.flatMap((c) => c.rows.map((r) => r.id)),
      has: (id) => !!props.loadMore && !!lastOf(id),
      load: async (id) => { const c = lastOf(id); return c ? (await moreRef.current(c))[0]?.id ?? null : null; },
    });
  }, [walk, props.loadMore]);

  async function add(stageKey: string, title: string): Promise<boolean> {
    const made = await props.onAdd?.(stageKey, title);
    if (!made) return false;
    setCols((c) => placeRow(c, made, fieldKey));
    settle(made.id);
    return true;
  }

  // One monitor for the board: a drop anywhere resolves through the pure `dropFrom`.
  const dropRef = useRef<(drop: NonNullable<ReturnType<typeof dropFrom>>, fromStage: unknown) => void>(() => {});
  const stagesRef = useRef(stages);
  useEffect(() => {
    stagesRef.current = stages;
    dropRef.current = (drop, fromStage) => {
      const same = fromStage === drop.stage.key;
      // Under a sort a card only changes column; let go in its own, it says why.
      if (!ordering) return same ? void sortedHint() : void moveTo(drop.recordId, drop.stage);
      if (drop.at === null) return; // let go where it already stands
      // A column with no other cards: its stage alone.
      const col = rowsRef.current.find((c) => c.stage?.key === drop.stage.key);
      const where = placeAt((col?.rows ?? []).filter((r) => r.id !== drop.recordId), drop.at);
      if (where) void place(drop.recordId, same ? null : drop.stage, where);
      else if (!same) void moveTo(drop.recordId, drop.stage);
    };
  });
  useEffect(() => monitorForElements({
    canMonitor: ({ source }) => source.data.kind === "wl-card",
    onDrop: ({ source, location }) => {
      const drop = dropFrom(source.data, location.current.dropTargets, stagesRef.current);
      if (drop) dropRef.current(drop, source.data.stageKey);
    },
  }), []);

  const onCommit = props.save ? (id: Id, column: string, value: unknown) => void commit(id, column, value) : undefined;
  const onRow = (row: RecordRow) => setCols((cs) => patchIn(cs, row.id, () => row));

  // The same label edit as the column menu's Move left / right.
  const order = useStageOrder(props.defs, props.field);
  const stageIds = cols.flatMap((c) => (c.stage ? [c.stage.id] : []));
  const sort = useSortable({
    kind: "wl-stage", ids: stageIds, axis: "horizontal", enabled: props.canEdit && order.ok, tilt: 2,
    // The lifted column is its head and first cards, not its full height.
    build: (_id, el) => { const c = el.cloneNode(true) as HTMLElement; c.style.width = `${el.offsetWidth}px`; c.style.maxHeight = "380px"; c.style.overflow = "hidden"; return c; },
    onMove: (id, to) => order.move(id, moved(stageIds, id, to)[to + 1] ?? null),
  });
  const board = useRef<HTMLDivElement | null>(null);
  // One function for the board's life: a new one each render is called with null and the element again, and `listRef` is state.
  const { listRef } = sort;
  const boardRef = useCallback((el: HTMLDivElement | null) => { board.current = el; listRef(el); }, [listRef]);
  useEffect(() => {
    const el = board.current;
    if (!el || !props.canEdit) return;
    return scrollWhileDragging(el, ["wl-card", "wl-stage"], "horizontal");
  }, [props.canEdit]);
  return (<>
    <div ref={boardRef} className="wl-kanban" role="group" aria-label={`Board by ${props.field.name}`} data-sorting={sort.sorting || undefined}>
      {cols.map((col) => {
        const key = col.stage?.id ?? "~none";
        return (
          <Column key={key} col={col} canEdit={props.canEdit} landsOnTop={props.landsOnTop ?? true} noun={noun} nouns={nouns} filtered={!!props.filtered}
            ordering={ordering} takesOwn={!!props.place}
            folded={folded.has(key)} onFold={() => toggle(key)}
            {...(col.stage && props.canEdit && order.ok ? { sortable: sort.item(col.stage.id), handle: sort.handle(col.stage.id) } : {})}
            onAdd={props.onAdd && col.stage ? (t) => add(col.stage!.key, t) : undefined}
            onMore={col.nextCursor && props.loadMore ? () => void more(col) : undefined}
            menu={col.stage ? <KanbanStageMenu defs={props.defs} field={props.field} stage={col.stage}
              onHide={props.onHideStage && cols.filter((c) => c.stage).length > 1 ? () => props.onHideStage!(col.stage!.key) : undefined} /> : undefined}>
            {col.rows.map((row, i) => <Card key={row.id} row={row} props={cardProps} stages={stages} settling={settling === row.id}
              onMove={(id, s) => void moveTo(id, s)} onCommit={onCommit} onRow={onRow} order={orderOf(col, i)} onStep={step} />)}
          </Column>
        );
      })}
      {!!props.hiddenStages?.length && (
        <button type="button" className="sx-kanban-hidden" onClick={props.onShowHidden} disabled={!props.onShowHidden}
          title={`Hidden in this view: ${props.hiddenStages.map((h) => h.label).join(", ")}`}>
          <EyeOff size={16} strokeWidth={1.75} aria-hidden />
          <span>{props.hiddenStages.length} hidden</span>
        </button>
      )}
      <AddStageColumn defs={props.defs} field={props.field} />
    </div>
    <HScrollBar target={board} />
  </>);
}
