"use client";

import { EmptyState } from "@/packages/brand/react/feedback";
import { NoMatch, type ViewFilter } from "@/components/views/ViewStates";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { AutoLoad } from "../AutoLoad";
import { ChevronRight } from "lucide-react";
import type { Operand } from "@/lib/core/query/ast";
import type { Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import { GALLERY_CARD_FIELDS, type CardSize, type CoverFit } from "@/lib/core/views/types";
import type { Cover } from "@/lib/ui/covers";
import type { Person, TeamRef } from "@/lib/ui/directory";
import type { GalleryData } from "@/lib/ui/gallery";
import type { Section } from "@/lib/ui/sections";
import { ColourDot } from "@/components/fields/ColourDot";
import { isLinkCell } from "@/lib/ui/link-chips";
import type { RowResult } from "@/lib/ui/record-actions";
import { answered, patchRow, settle } from "@/lib/ui/optimistic";
import { toast } from "@/packages/brand/react/Toaster";
import { CARD_ACTS, CardField } from "@/components/views/kanban/CardField";
import type { LinkApi } from "@/components/fields/LinkPicker";
import { groupLabel } from "@/components/views/table/TableView";
import { resolveColumns } from "@/components/views/table/columns";
import { CardCover } from "./Cover";
import { rolesOf } from "@/lib/core/roles";
import { useLive } from "@/lib/ui/live";
import { groupAt, keepLoaded, withTail } from "@/lib/ui/board-live";

/**
 * Windowed like the table: only the rows of cards in view are in the DOM. The title is the keyboard path to
 * the record.
 */
type Page = { rows: RecordRow[]; nextCursor: string | null; covers: Record<Id, Cover> };
type Props = {
  defs: ObjectTypeDef;
  data: GalleryData;
  filter?: ViewFilter;
  columns: readonly string[];
  groupBy: Operand | null;
  people: readonly Person[];
  teams: readonly TeamRef[];
  onOpen: (id: Id) => void;
  /** `groupKey` undefined: the next page; else a section's first or next page. */
  loadPage: (cursor: string | null, groupKey?: unknown, want?: number) => Promise<Page | null>;
  /** What the cards were read for: a re-read of the same keeps those loaded past the first page. */
  queryKey?: string;
  settings?: ReactNode;
  /** Without it the card's values only show. */
  save?: (recordId: Id, column: string, value: unknown, expectedVersion: number) => Promise<RowResult>;
  canEdit?: boolean;
  linkApi?: LinkApi;
  /** Null for none. Absent: the card's first status field. */
  pillField?: string | null;
};

/** Each size's narrowest card and cover height (px); the grid fits as many columns as the width allows. */
const MIN_W: Record<CardSize, number> = { s: 200, m: 260, l: 340 };
const COVER_H: Record<CardSize, number> = { s: 120, m: 168, l: 232 };
const GAP = 16;
const PAD = 16;
const SSR_WIDTH = 1200;

type Item =
  | { kind: "head"; sk: string; section: Section; collapsed: boolean }
  | { kind: "cards"; rows: RecordRow[]; first: number }
  | { kind: "more"; sk: string; section: Section };

const sectionKey = (s: Section) => JSON.stringify(s.key ?? null);

const isSet = (v: unknown) => v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && v.length === 0) && !(isLinkCell(v) && v.total === 0);

const GalleryCard = memo(function GalleryCard({ row, cover, band = false, size, fit, fields, pillCol, defs, people, teams, onOpen, pos, setSize, onCommit, linkApi, onRow }: {
  row: RecordRow; cover: Cover | undefined; size: CardSize; fit: CoverFit; fields: ReturnType<typeof resolveColumns>;
  /** Another card in its row has a cover, so this one keeps the same band (empty) and the row lines up. */
  band?: boolean;
  /** The field drawn as the card's coloured block (absent: none). */
  pillCol: ReturnType<typeof resolveColumns>[number] | undefined;
  defs: ObjectTypeDef; people: readonly Person[]; teams: readonly TeamRef[]; onOpen: (id: Id) => void; pos: number; setSize: number;
  onCommit?: (recordId: Id, column: string, value: unknown) => void;
  linkApi?: LinkApi; onRow?: (row: RecordRow) => void;
}) {
  const editable = !!onCommit;
  const statusCol = pillCol;
  const rows = fields.filter((c) => c !== statusCol && (editable || isSet(row.values[c.key])));
  const pill = statusCol && (editable || isSet(row.values[statusCol.key])) && (
    <div className="sx-gcard-status">
      <CardField row={row} field={statusCol.field!} defs={defs} people={people} teams={teams} canEdit={editable} onCommit={onCommit} onOpen={onOpen} variant="pill" />
    </div>
  );
  return (
    <article className="sx-gcard" role="listitem" aria-posinset={pos} aria-setsize={setSize} data-record={row.id} data-cover={cover ? "" : undefined}
      // The whole card opens the record for a pointer; the title is the keyboard path.
      onClick={(e) => { if (!(e.target as HTMLElement).closest(CARD_ACTS)) onOpen(row.id); }}>
      {cover ? <div className="sx-gcard-media"><CardCover cover={cover} size={size} fit={fit} />{pill}</div>
        : band && <div className="sx-gcard-media"><div className="sx-cover sx-cover-none" aria-hidden="true" />{pill}</div>}
      <div className="sx-gcard-body">
        {!cover && !band && pill}
        <button type="button" className="sx-gcard-title" title={row.title.length > 80 ? row.title : undefined} onClick={() => onOpen(row.id)}>{row.title}</button>
        {rows.length > 0 && (
          <div className="sx-card-fields sx-gcard-fields">
            {rows.map((c) => <CardField key={c.key} row={row} field={c.field!} defs={defs} people={people} teams={teams} canEdit={editable} onCommit={onCommit} onOpen={onOpen}
              linkApi={linkApi} onRow={onRow} />)}
          </div>
        )}
        <span className="wl-cell-id sx-gcard-id">{row.displayId}</span>
      </div>
    </article>
  );
});

export function GalleryView({ defs, data, filter, columns, groupBy, people, teams, onOpen, loadPage, queryKey, settings, save, canEdit = false, linkApi, pillField }: Props) {
  const { size, fit } = data.settings;
  const [rows, setRows] = useState(data.rows);
  const [cursor, setCursor] = useState(data.nextCursor);
  const [sections, setSections] = useState(data.sections);
  const [covers, setCovers] = useState(data.covers);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const now = useRef({ rows, nextCursor: cursor, sections });
  now.current = { rows, nextCursor: cursor, sections };
  const readFor = useRef(queryKey);
  useEffect(() => {
    const same = readFor.current === queryKey;
    readFor.current = queryKey;
    const list = { rows: data.rows, nextCursor: data.nextCursor };
    const whole = same && !data.sections ? keepLoaded([list], [now.current], () => null) : { groups: [list], tails: [] };
    const parts = same && data.sections ? keepLoaded(data.sections, now.current.sections ?? [], (s) => s.key) : { groups: data.sections, tails: [] };
    setRows(whole.groups[0]!.rows); setCursor(whole.groups[0]!.nextCursor); setSections(parts.groups);
    const again = whole.tails.length + parts.tails.length > 0;
    setCovers((c) => (again ? { ...c, ...data.covers } : data.covers));
    let live = true;
    for (const t of whole.tails) void loadPage(t.cursor, undefined, t.want).then((page) => {
      if (!live || !page) return;
      const next = withTail(now.current, list, whole.groups[0], page);
      if (next === now.current) return;
      setRows(next.rows); setCursor(next.nextCursor); setCovers((c) => ({ ...c, ...page.covers }));
    });
    for (const t of parts.tails) void loadPage(t.cursor, t.key, t.want).then((page) => {
      if (!live || !page) return;
      setSections((ss) => ss && ss.map((s) => (JSON.stringify(s.key ?? null) !== JSON.stringify(t.key) ? s
        : withTail(s, groupAt(data.sections!, (x) => x.key, t.key), groupAt(parts.groups!, (x) => x.key, t.key), page))));
      setCovers((c) => ({ ...c, ...page.covers }));
    });
    return () => { live = false; };
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const held = useRef({ rows, sections });
  held.current = { rows, sections };
  const patch = useCallback((id: Id, fn: (r: RecordRow) => RecordRow) => {
    const map = (rs: RecordRow[]) => (rs.some((r) => r.id === id) ? rs.map((r) => (r.id === id ? fn(r) : r)) : rs);
    setRows(map);
    setSections((ss) => ss && ss.map((x) => { const next = map(x.rows); return next === x.rows ? x : { ...x, rows: next }; }));
  }, []);
  const onCommit = useMemo(() => (save && canEdit ? function commit(id: Id, column: string, value: unknown) {
    const before = [...held.current.rows, ...(held.current.sections ?? []).flatMap((x) => x.rows)].find((r) => r.id === id);
    if (!before) return;
    patch(id, (r) => patchRow(r, column, value));
    void save(id, column, value, before.version).then((res) => {
      const s = settle(before, res);
      patch(id, (r) => answered(r, before, column, res));
      if (s.toast) toast(s.toast.message, { tone: s.toast.tone, ...(s.retry ? { action: { label: "Apply mine again", onClick: () => commit(id, column, value) } } : {}) });
    });
  } : undefined), [save, canEdit, patch]);
  const onRow = useCallback((row: RecordRow) => patch(row.id, () => row), [patch]);
  // Every card shown is watched, the pages loaded since included, so one that stops being readable is `revoked`
  // like a first-page card.
  useLive({}, useMemo(() => [...rows, ...(sections ?? []).flatMap((s) => s.rows)].map((r) => r.id), [rows, sections]));

  // Up to six of the view's fields; the number and title are drawn by the card itself.
  const fields = useMemo(() => resolveColumns(defs, columns).filter((c) => c.field).slice(0, GALLERY_CARD_FIELDS), [defs, columns]);
  // The default pill is the main status once a person has chosen one (and the card shows it), else the first
  // status shown.
  const pillCol = useMemo(() => (pillField === undefined ? (rolesOf(defs).chosen.status ? fields.find((c) => c.field!.id === rolesOf(defs).status?.id) : undefined) ?? fields.find((c) => c.field!.type === "status")
    : pillField === null ? undefined : fields.find((c) => c.key === pillField) ?? resolveColumns(defs, [pillField]).find((c) => c.key === pillField && c.field)), [fields, pillField, defs]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(SSR_WIDTH);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([e]) => setWidth(e!.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const perRow = Math.max(1, Math.floor((width - 2 * PAD + GAP) / (MIN_W[size] + GAP)));

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    const chunk = (rs: RecordRow[], base: number) => {
      for (let i = 0; i < rs.length; i += perRow) out.push({ kind: "cards", rows: rs.slice(i, i + perRow), first: base + i });
    };
    if (!sections) { chunk(rows, 0); return out; }
    let base = 0;
    for (const s of sections) {
      const sk = sectionKey(s);
      const shut = collapsed.has(sk);
      out.push({ kind: "head", sk, section: s, collapsed: shut });
      if (!shut) {
        chunk(s.rows, base);
        if (!s.loaded || s.nextCursor) out.push({ kind: "more", sk, section: s });
      }
      base += s.count;
    }
    return out;
  }, [rows, sections, collapsed, perRow]);

  const setSize = sections ? sections.reduce((n, s) => n + s.count, 0) : data.total;
  const fieldsH = fields.length * 36;
  const estimate = useCallback((i: number) => {
    const it = items[i];
    if (!it || it.kind !== "cards") return it?.kind === "head" ? 44 : 48;
    const anyCover = it.rows.some((r) => covers[r.id]);
    return (anyCover ? COVER_H[size] : 0) + 20 + fieldsH + 18 + 40 + GAP;
  }, [items, covers, size, fieldsH]);

  const virtualizer = useVirtualizer({
    count: items.length, getScrollElement: () => scrollRef.current, estimateSize: estimate, overscan: 4,
    initialRect: { width: SSR_WIDTH, height: 800 }, paddingStart: PAD, paddingEnd: PAD,
  });
  const virtual = virtualizer.getVirtualItems();

  const loading = useRef(false);
  const more = useCallback(async () => {
    if (!cursor || loading.current) return;
    loading.current = true;
    const page = await loadPage(cursor);
    loading.current = false;
    if (!page) return;
    setRows((rs) => { const seen = new Set(rs.map((r) => r.id)); return [...rs, ...page.rows.filter((r) => !seen.has(r.id))]; });
    setCovers((c) => ({ ...c, ...page.covers }));
    setCursor(page.nextCursor);
  }, [cursor, loadPage]);
  const last = virtual.at(-1)?.index ?? 0;
  useEffect(() => { if (!sections && cursor && last >= items.length - 3) void more(); }, [last, items.length, cursor, sections, more]);

  const sectionMore = async (s: Section) => {
    const page = await loadPage(s.loaded ? s.nextCursor : null, s.key ?? null);
    if (!page) return;
    const sk = sectionKey(s);
    setSections((ss) => ss && ss.map((x) => (sectionKey(x) !== sk ? x : {
      ...x, loaded: true, nextCursor: page.nextCursor, rows: [...x.rows, ...page.rows.filter((r) => !x.rows.some((y) => y.id === r.id))],
    })));
    setCovers((c) => ({ ...c, ...page.covers }));
  };
  const toggle = (sk: string) => setCollapsed((c) => { const n = new Set(c); if (n.has(sk)) n.delete(sk); else n.add(sk); return n; });

  // The budget's mark: the first frame with cards in the DOM (as the table's grid-painted).
  useEffect(() => {
    requestAnimationFrame(() => { if (document.querySelector(".sx-gcard")) performance.mark("gallery-painted"); });
  }, []);

  return (
    <div className="sx-gallery-wrap">
      <div className="sx-gallery-tools">
        <span className="sx-board-count fx-num" aria-live="polite">{setSize.toLocaleString("en-GB")} record{setSize === 1 ? "" : "s"}</span>
        <span className="wl-spacer" />
        {settings}
      </div>
      <div ref={scrollRef} className="sx-gallery" data-size={size} role="list" aria-label="Gallery"
        style={{ ["--sx-gallery-cols" as string]: perRow, ["--sx-cover-h" as string]: `${COVER_H[size]}px` }}>
        <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
          {virtual.map((v) => {
            const it = items[v.index]!;
            return (
              <div key={v.key} data-index={v.index} ref={virtualizer.measureElement} role="none" className="sx-gallery-row"
                style={{ position: "absolute", top: 0, left: 0, right: 0, transform: `translateY(${v.start}px)` }}>
                {it.kind === "cards" ? (
                  <div className="sx-gallery-cards" role="none">
                    {it.rows.map((r, i) => (
                      <GalleryCard key={r.id} row={r} cover={covers[r.id]} band={it.rows.some((x) => covers[x.id])} size={size} fit={fit} fields={fields} pillCol={pillCol} defs={defs} people={people} teams={teams}
                        onOpen={onOpen} pos={it.first + i + 1} setSize={setSize} onCommit={onCommit} linkApi={onCommit ? linkApi : undefined} onRow={onRow} />
                    ))}
                  </div>
                ) : it.kind === "head" ? (() => {
                  const look = groupLabel(it.section.key, groupBy!, defs, people, teams);
                  return (
                    <div className="sx-gallery-head" role="none">
                      <button type="button" className="sx-gallery-head-btn" aria-expanded={!it.collapsed} onClick={() => toggle(it.sk)}>
                        <ChevronRight size={16} strokeWidth={1.75} aria-hidden className="sx-chevron" data-open={!it.collapsed} />
                        {look.colour && <ColourDot colour={look.colour} />}
                        <span className="sx-gallery-head-label">{look.label}</span>
                        <span className="sx-column-count fx-num" data-colour={look.colour ?? "grey"}>{it.section.count.toLocaleString("en-GB")}</span>
                      </button>
                    </div>
                  );
                })() : (
                  <div className="sx-gallery-more" role="none">
                    {!it.section.loaded && <AutoLoad sk={`gallery:${sectionKey(it.section)}`} load={() => void sectionMore(it.section)} />}
                    <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => void sectionMore(it.section)}>
                      {it.section.loaded ? `Show more (${(it.section.count - it.section.rows.length).toLocaleString("en-GB")} left)` : `Show ${it.section.count.toLocaleString("en-GB")}`}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {setSize === 0 && (filter ? <NoMatch bare filter={filter} /> : <EmptyState bare title="Nothing here yet" />)}
      </div>
    </div>
  );
}
