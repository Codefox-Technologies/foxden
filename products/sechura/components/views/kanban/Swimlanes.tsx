"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLive } from "@/lib/ui/live";
import { groupAt, keepLoaded, withTail } from "@/lib/ui/board-live";
import { dropTargetForElements, monitorForElements } from "@atlaskit/pragmatic-drag-and-drop/adapter/element-adapter";
import { ChevronRight } from "lucide-react";
import type { Operand } from "@/lib/core/query/ast";
import type { FieldDef, Id, RecordRow, StageDef } from "@/lib/core/types";
import type { KanbanColumn } from "@/lib/ui/board-data";
import type { Cover } from "@/lib/ui/covers";
import type { Col } from "@/lib/ui/kanban-model";
import type { RowResult } from "@/lib/ui/record-actions";
import type { Lane } from "@/lib/ui/swimlanes";
import { findCard, laneDropFrom, laneId, laneKeyOf, laneWrite, moveAcross, placeInLanes, type LaneState } from "@/lib/ui/swimlane-model";
import { ColourDot } from "@/components/fields/ColourDot";
import { groupLabel } from "@/components/views/table/TableView";
import { answered, patchRow, settle as settleRow } from "@/lib/ui/optimistic";
import { Plus } from "lucide-react";
import { ICON_SM } from "@/components/ui/icons";
import { toast } from "@/packages/brand/react/Toaster";
import { scrollWhileDragging } from "@/components/dnd/drag";
import { Card, ColumnEmpty, Composer, type CardLane, type KanbanProps } from "./KanbanView";
import "../gallery/gallery.css";
import { HScrollBar } from "../HScrollBar";
import { nounsOf } from "@/lib/core/roles";

/**
 * Dragging a card into another lane's cell sets both its stage and the lane's field in one update; a refused
 * move springs back and says why. The keyboard path is the card's "Move to…" menu, which lists the other lanes
 * too.
 */
type Props = Omit<KanbanProps, "columns" | "move" | "loadMore" | "onAdd"> & {
  lanes: Lane[];
  groupBy: Operand;
  /** The lane field when it is a field (null for an attribute such as "created by"). */
  laneField: FieldDef | null;
  move: (recordId: Id, set: Record<string, unknown>, expectedVersion: number) => Promise<RowResult>;
  loadLane: (laneKey: unknown) => Promise<{ columns: KanbanColumn[]; covers: Record<Id, Cover> } | null>;
  loadCell: (laneKey: unknown, stageId: Id | null, cursor: string, want?: number) => Promise<{ rows: RecordRow[]; nextCursor: string | null; covers: Record<Id, Cover> } | null>;
  onAdd?: (stageKey: string, laneKey: unknown, title: string) => Promise<RecordRow | null>;
};

const stageIdOf = (c: Col) => c.stage?.id ?? null;
const SETTLE_MS = 420;
const toState = (ls: Lane[]): LaneState[] => ls.map((l) => ({ key: l.key, count: l.count, loaded: l.loaded, cols: l.columns.map((c) => ({ stage: c.stage, count: c.count, rows: c.rows, nextCursor: c.nextCursor })) }));

function Cell({ col, laneKey, canDropHere, noun, nouns, label, filtered, onAdd, onMore, children }: {
  col: Col; laneKey: unknown; canDropHere: (source: Record<string | symbol, unknown>) => boolean; noun: string; nouns: string; label: string; filtered: boolean;
  onAdd?: (title: string) => Promise<boolean>; onMore?: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const [over, setOver] = useState(false);
  const [composing, setComposing] = useState(false);
  const stageKey = col.stage?.key ?? null;
  const lid = laneId(laneKey);
  const canRef = useRef(canDropHere);
  canRef.current = canDropHere;
  useEffect(() => {
    if (!ref.current || stageKey === null) return; // "No stage" takes no drops
    return dropTargetForElements({
      element: ref.current,
      getData: () => ({ kind: "wl-cell", stageKey, laneKey: lid }),
      canDrop: ({ source }) => canRef.current(source.data),
      onDragEnter: () => setOver(true),
      onDragLeave: () => setOver(false),
      onDrop: () => setOver(false),
    });
  }, [stageKey, lid]);
  return (
    <section ref={ref} className="wl-column" data-over={over} data-stage={stageKey ?? ""} data-colour={col.stage?.colour ?? "grey"}
      aria-label={`${col.stage?.label ?? "No stage"} in ${label}, ${col.count} record${col.count === 1 ? "" : "s"}`}>
      <div className="wl-column-body">
        {composing && onAdd && <Composer noun={noun} label={`New ${noun} in ${col.stage?.label}, ${label}`} onAdd={onAdd} onClose={() => setComposing(false)} />}
        {children}
        {col.rows.length === 0 && !composing && <ColumnEmpty filtered={filtered} noun={noun} nouns={nouns} canAdd={false} />}
        {onMore && <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm sx-column-more" onClick={onMore}>Show more ({col.count - col.rows.length} left)</button>}
      </div>
      {onAdd && !composing && <div className="sx-column-foot"><button type="button" className="sx-add-btn" onClick={() => setComposing(true)}><Plus {...ICON_SM} aria-hidden />Add {noun}</button></div>}
    </section>
  );
}

export function Swimlanes(props: Props) {
  const { defs, field, groupBy, laneField, people, teams } = props;
  const [lanes, setLanes] = useState<LaneState[]>(() => toState(props.lanes));
  const [covers, setCovers] = useState<Record<Id, Cover>>(props.covers ?? {});
  // Every card shown is watched, the lanes and pages loaded since included, so one that stops being readable is
  // `revoked` like a first-page card.
  useLive({}, useMemo(() => lanes.flatMap((l) => l.cols.flatMap((c) => c.rows.map((r) => r.id))), [lanes]));
  // Lanes past the eager few start shut (they haven't loaded); the rest start open.
  const [shut, setShut] = useState<ReadonlySet<string>>(() => new Set(props.lanes.filter((l) => !l.loaded).map((l) => laneId(l.key))));
  const readFor = useRef(props.queryKey);
  // A re-read (any change to the board) leaves each lane open or shut as the person has it. An open one past the eager
  // few comes without its cards: it keeps those it shows while they are read again.
  useEffect(() => {
    const was = new Map(lanesRef.current.map((l) => [laneId(l.key), l]));
    const same = readFor.current === props.queryKey;
    readFor.current = props.queryKey;
    const fresh = toState(props.lanes);
    const open = fresh.filter((l) => !l.loaded && was.get(laneId(l.key))?.loaded && !shut.has(laneId(l.key)));
    const again = new Set(open.map((l) => laneId(l.key)));
    let live = true;
    /** A lane's cells as read, with the cards loaded past their first pages kept, and read again by `read`. */
    const cells = (id: string, key: unknown, cols: Col[], had: Col[] = []) => {
      const kept = keepLoaded(cols, same ? had : [], stageIdOf);
      return { cols: kept.groups, read: () => { for (const t of kept.tails) void props.loadCell(key, t.key as Id | null, t.cursor!, t.want).then((page) => {
        if (!live || !page) return;
        setLanes((ls) => ls.map((x) => (laneId(x.key) !== id ? x : { ...x, cols: x.cols.map((c) => (stageIdOf(c) !== t.key ? c
          : withTail(c, groupAt(cols, stageIdOf, t.key), groupAt(kept.groups, stageIdOf, t.key), page))) })));
        setCovers((c) => ({ ...c, ...page.covers }));
      }); } };
    };
    const drawn = fresh.map((l) => ({ l, ...cells(laneId(l.key), l.key, l.cols, was.get(laneId(l.key))?.cols) }));
    setLanes(drawn.map(({ l, cols }) => (again.has(laneId(l.key)) ? { ...l, cols: was.get(laneId(l.key))!.cols, loaded: true } : { ...l, cols })));
    setCovers((c) => (same ? { ...c, ...props.covers } : props.covers ?? {}));
    setShut(new Set(props.lanes.filter((l) => (was.has(laneId(l.key)) ? shut.has(laneId(l.key)) : !l.loaded)).map((l) => laneId(l.key))));
    for (const d of drawn) d.read();
    for (const l of open) void props.loadLane(l.key).then((res) => {
      if (!live) return;
      const id = laneId(l.key);
      if (!res) {
        setShut((s) => new Set(s).add(id));
        return setLanes((ls) => ls.map((x) => (laneId(x.key) === id ? { ...x, cols: [], loaded: false } : x)));
      }
      const next = cells(id, l.key, res.columns.map((c) => ({ stage: c.stage, count: c.count, rows: c.rows, nextCursor: c.nextCursor })), lanesRef.current.find((x) => laneId(x.key) === id)?.cols);
      setLanes((ls) => ls.map((x) => (laneId(x.key) !== id ? x : { ...x, cols: next.cols })));
      setCovers((c) => ({ ...c, ...res.covers }));
      next.read();
    });
    return () => { live = false; };
  }, [props.lanes, props.covers]); // eslint-disable-line react-hooks/exhaustive-deps
  const stages = useMemo(() => [...defs.stages.get(field.id) ?? []].filter((s) => !s.archivedAt && !props.hiddenStages?.some((h) => h.key === s.key)), [defs, field.id, props.hiddenStages]);
  const noun = defs.name.toLowerCase();
  const nouns = nounsOf(defs).many.toLowerCase();
  const writable = !!laneWrite(laneField, "x");
  const look = (k: unknown) => groupLabel(k, groupBy, defs, people, teams);
  const [settling, setSettling] = useState<Id | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settle = (id: Id) => {
    setSettling(id);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setSettling(null), SETTLE_MS);
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const laneOf = (r: RecordRow, fallback: unknown) => (laneField ? laneKeyOf(r, laneField) : fallback);

  async function moveTo(recordId: Id, to: { laneKey: unknown; stage: StageDef }) {
    const before = lanes;
    const from = findCard(before, recordId);
    if (!from) return;
    const next = moveAcross(before, recordId, to, field.key, laneField);
    if (!next) {
      if (laneId(from.lane.key) !== laneId(to.laneKey)) toast(`A card can't be moved into that lane.`, { tone: "info" });
      return;
    }
    setLanes(next);
    settle(recordId);
    const set: Record<string, unknown> = {};
    if (from.col.stage?.key !== to.stage.key) set[field.key] = to.stage.key;
    if (laneId(from.lane.key) !== laneId(to.laneKey) && laneField) set[laneField.key] = laneWrite(laneField, to.laneKey)!.value;
    const res = await props.move(recordId, set, from.row.version);
    if (res.ok && res.data) return setLanes((ls) => placeInLanes(ls, res.data!, field.key, (r) => laneOf(r, to.laneKey)));
    // Refused (entry rule, permission, conflict): spring back, then show the server's version if it sent one.
    setLanes(res.current ? placeInLanes(before, res.current, field.key, (r) => laneOf(r, from.lane.key)) : before);
    settle(recordId);
    toast(res.error ?? "Not moved. Try again.", { tone: res.code === "version_conflict" ? "info" : "danger" });
  }

  const lanesRef = useRef(lanes);
  lanesRef.current = lanes;
  const patchLanes = (ls: LaneState[], id: Id, fn: (r: RecordRow) => RecordRow): LaneState[] => ls.map((l) => (!l.cols.some((c) => c.rows.some((r) => r.id === id)) ? l
    : { ...l, cols: l.cols.map((c) => (c.rows.some((r) => r.id === id) ? { ...c, rows: c.rows.map((r) => (r.id === id ? fn(r) : r)) } : c)) }));
  async function commit(recordId: Id, column: string, value: unknown) {
    const found = findCard(lanesRef.current, recordId);
    if (!found || !props.save) return;
    const before = found.row;
    setLanes((ls) => patchLanes(ls, recordId, (r) => patchRow(r, column, value)));
    const res = await props.save(recordId, column, value, before.version);
    const s = settleRow(before, res);
    // A change to the stage or the lane's field moves the card; anything else stays where it is.
    setLanes((ls) => {
      const now = findCard(ls, recordId)?.row;
      const row = now && answered(now, before, column, res);
      return !row ? ls : column === field.key || column === laneField?.key ? placeInLanes(ls, row, field.key, (r) => laneOf(r, found.lane.key)) : patchLanes(ls, recordId, () => row);
    });
    if (s.toast) toast(s.toast.message, { tone: s.toast.tone, ...(s.retry ? { action: { label: "Apply mine again", onClick: () => void commit(recordId, column, value) } } : {}) });
  }
  const onCommit = props.save ? (id: Id, column: string, value: unknown) => void commit(id, column, value) : undefined;
  const onRow = (row: RecordRow) => setLanes((ls) => patchLanes(ls, row.id, () => row));

  const moveRef = useRef(moveTo);
  useEffect(() => { moveRef.current = moveTo; });
  useEffect(() => monitorForElements({
    canMonitor: ({ source }) => source.data.kind === "wl-card",
    onDrop: ({ source, location }) => {
      const drop = laneDropFrom(source.data, location.current.dropTargets, stages);
      if (drop) void moveRef.current(drop.recordId, { laneKey: drop.laneKey, stage: drop.stage });
    },
  }), [stages]);

  async function toggle(l: LaneState) {
    const id = laneId(l.key);
    if (!l.loaded) {
      const res = await props.loadLane(l.key);
      if (!res) return;
      setLanes((ls) => ls.map((x) => (laneId(x.key) !== id ? x : { ...x, loaded: true, cols: res.columns.map((c) => ({ stage: c.stage, count: c.count, rows: c.rows, nextCursor: c.nextCursor })) })));
      setCovers((c) => ({ ...c, ...res.covers }));
    }
    setShut((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  }

  async function more(l: LaneState, col: Col) {
    if (!col.nextCursor) return;
    const page = await props.loadCell(l.key, col.stage?.id ?? null, col.nextCursor);
    if (!page) return;
    const id = laneId(l.key);
    setLanes((ls) => ls.map((x) => (laneId(x.key) !== id ? x : { ...x, cols: x.cols.map((c) => (c.stage?.id !== col.stage?.id ? c
      : { ...c, rows: [...c.rows, ...page.rows.filter((r) => !c.rows.some((y) => y.id === r.id))], nextCursor: page.nextCursor })) })));
    setCovers((c) => ({ ...c, ...page.covers }));
  }

  async function add(l: LaneState, stageKey: string, title: string): Promise<boolean> {
    const made = await props.onAdd?.(stageKey, l.key, title);
    if (!made) return false;
    setLanes((ls) => placeInLanes(ls, made, field.key, (r) => laneOf(r, l.key)));
    settle(made.id);
    return true;
  }

  const totals = new Map<string | null, number>();
  for (const l of lanes) for (const c of l.cols) totals.set(c.stage?.key ?? null, (totals.get(c.stage?.key ?? null) ?? 0) + c.count);
  const heads: Array<StageDef | null> = [...stages, ...(lanes.some((l) => l.cols.some((c) => c.stage === null)) ? [null] : [])];
  const laneOptions = lanes.filter((l) => laneWrite(laneField, l.key)).map((l) => ({ key: l.key, label: look(l.key).label }));
  const cardProps = { ...props, columns: [], move: async () => ({}), covers } as unknown as KanbanProps;
  const canDropInto = (laneKey: unknown, stageKey: string | null) => (source: Record<string | symbol, unknown>) => {
    if (source.kind !== "wl-card" || !props.canEdit) return false;
    const sameLane = source.laneKey === laneId(laneKey);
    return sameLane ? source.stageKey !== stageKey : writable && !!laneWrite(laneField, laneKey);
  };

  const lanesEl = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = lanesEl.current;
    if (!el || !props.canEdit) return;
    return scrollWhileDragging(el, ["wl-card"]);
  }, [props.canEdit]);

  return (<>
    <div ref={lanesEl} className="sx-lanes" role="group" aria-label={`Board by ${field.name}, in lanes by ${laneField?.name ?? "group"}`} style={{ ["--sx-lane-cols" as string]: heads.length }}>
      <div className="sx-lanes-head" aria-hidden="true">
        {heads.map((s) => (
          <div key={s?.id ?? "~none"} className="wl-column-head" data-colour={s?.colour ?? "grey"}>
            <span className="sx-column-name" title={s?.label ?? "No stage"}>{s?.label ?? "No stage"}</span>
            <span className="sx-column-count fx-num">{(totals.get(s?.key ?? null) ?? 0).toLocaleString("en-GB")}</span>
          </div>
        ))}
      </div>
      {lanes.map((l) => {
        const id = laneId(l.key);
        const open = !shut.has(id);
        const lk = look(l.key);
        const lane: CardLane = { key: l.key, options: writable ? laneOptions : [], onMove: (rid, k) => {
          const f = findCard(lanes, rid);
          const stage = stages.find((s) => s.key === f?.col.stage?.key) ?? stages[0];
          if (stage) void moveTo(rid, { laneKey: k, stage });
        } };
        return (
          <section key={id} className="sx-lane" aria-label={`${lk.label}, ${l.count} record${l.count === 1 ? "" : "s"}`} data-lane={id}>
            <div className="sx-lane-head">
              <button type="button" className="sx-lane-toggle" aria-expanded={open} onClick={() => void toggle(l)}>
                <ChevronRight size={16} strokeWidth={1.75} aria-hidden className="sx-chevron" />
                {lk.colour && <ColourDot colour={lk.colour} />}
                <span>{lk.label}</span>
                <span className="sx-column-count fx-num" data-colour={lk.colour ?? "grey"}>{l.count.toLocaleString("en-GB")}</span>
              </button>
            </div>
            {open && l.loaded && (
              <div className="sx-lane-cells">
                {heads.map((s) => {
                  const col = l.cols.find((c) => (c.stage?.key ?? null) === (s?.key ?? null)) ?? { stage: s, count: 0, rows: [], nextCursor: null };
                  return (
                    <Cell key={s?.id ?? "~none"} col={col} laneKey={l.key} canDropHere={canDropInto(l.key, s?.key ?? null)} noun={noun} nouns={nouns} label={lk.label} filtered={!!props.filtered}
                      onAdd={props.onAdd && s && laneWrite(laneField, l.key) ? (t) => add(l, s.key, t) : undefined}
                      onMore={col.nextCursor ? () => void more(l, col) : undefined}>
                      {col.rows.map((row) => <Card key={row.id} row={row} props={cardProps} stages={stages} settling={settling === row.id} lane={lane}
                        onMove={(rid, st) => void moveTo(rid, { laneKey: l.key, stage: st })} onCommit={onCommit} onRow={onRow} />)}
                    </Cell>
                  );
                })}
              </div>
            )}
          </section>
        );
      })}
    </div>
    <HScrollBar target={lanesEl} />
  </>);
}
