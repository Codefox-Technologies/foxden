"use client";

import { attempt } from "@/lib/ui/attempt";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { Select } from "@/packages/brand/react/controls";
import { rolesOf } from "@/lib/core/roles";
import Link from "next/link";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { CornerDownRight, Pencil, Plus } from "lucide-react";
import type { FieldDef, Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import type { LinkRef } from "@/lib/core/records/read";
import type { RecordCardData } from "@/lib/ui/record-card";
import type { Children } from "@/lib/ui/subitems";
import { holdsValue, isLinkField } from "@/lib/ui/field-kinds";
import { stagesOf } from "@/lib/ui/filter-facets";
import { useLive } from "@/lib/ui/live";
import { patchRow, settle } from "@/lib/ui/optimistic";
import { loadChildrenAction } from "@/app/(work)/actions";
import { FieldValue } from "@/components/fields/FieldValue";
import { FieldEditor, FloatingEditor } from "@/components/fields/FieldEditor";
import { isInlineEditable } from "@/components/fields/format";
import { toast } from "@/packages/brand/react/Toaster";
import { Skeleton } from "@/packages/brand/react/Skeleton";
import type { RecordCardApi } from "./RecordCard";

/**
 * Only readable sub-items arrive (lib/ui/subitems.ts); a cell the viewer may not change is refused by the
 * server and put back.
 */
type Props = {
  record: RecordRow;
  /** The sub-items the card was read with (titles only), drawn until their values load. */
  initial: LinkRef[];
  subBoards: RecordCardData["subBoards"];
  canEdit: boolean;
  api: Pick<RecordCardApi, "saveCell" | "createRecord">;
  people: RecordCardData["people"];
  teams: RecordCardData["teams"];
  onOpenRecord?: (id: Id) => void;
  onAdded: (row: RecordRow) => void;
};

function columnsOf(defs: ObjectTypeDef, header?: string[]): FieldDef[] {
  const usable = defs.fields.filter((f) => !f.archivedAt && holdsValue(f));
  const chosen = (header ?? []).map((k) => usable.find((f) => f.key === k && !isLinkField(f))).filter((f): f is FieldDef => !!f);
  if (chosen.length) return chosen;
  const first = (types: FieldDef["type"][]) => usable.find((f) => types.includes(f.type));
  return [first(["status"]), first(["person", "people"]), first(["date", "date_range", "datetime"])].filter((f): f is FieldDef => !!f);
}

export function SubItems({ record, initial, subBoards, canEdit, api, people, teams, onOpenRecord, onAdded }: Props) {
  const [loaded, setLoaded] = useState<Children | null>(null);
  const [tick, setTick] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [flash, setFlash] = useState<{ key: string } | null>(null);
  useEffect(() => {
    if (!flash) return;
    const timeout = setTimeout(() => setFlash(null), 900);
    return () => clearTimeout(timeout);
  }, [flash]);
  const [renaming, setRenaming] = useState<{ id: Id; text?: string; error?: string } | null>(null);
  const anchors = useRef<Record<string, HTMLElement | null>>({});
  useEffect(() => {
    let live = true;
    void attempt(loadChildrenAction(record.id)).then((res) => {
      if (!live) return;
      setFailed(res.ok ? null : res.error ?? "");
      if (res.ok && res.data) setLoaded(res.data);
    });
    return () => { live = false; };
  }, [record.id, record.version, tick]);

  const [failed, setFailed] = useState<string | null>(null);
  const [paging, setPaging] = useState(false);
  async function showMore() {
    const after = loaded?.more?.[0];
    if (!after || paging) return;
    setPaging(true);
    try {
      const result = await attempt(loadChildrenAction(record.id, after));
      const page = result.data;
      if (!result.ok || !page) return void toast(result.error ?? "Couldn't load the sub-items.", { tone: "danger" });
      setLoaded((current) => {
        if (!current || current.more?.[0] !== after) return current;
        const seen = new Set(current.rows.map((r) => r.id));
        return { ...current, rows: [...current.rows, ...page.rows.filter((r) => !seen.has(r.id))],
          more: [...(page.more ?? []), ...current.more.slice(1)], headers: { ...current.headers, ...page.headers },
          readOnly: [...(current.readOnly ?? []), ...(page.readOnly ?? [])] };
      });
    } finally { setPaging(false); }
  }

  const rows = loaded?.rows ?? null;
  // A new record's frame doesn't name its parent, so any new one looks. Read again only once nothing here is
  // being edited or saved: an edit keeps the version it was opened on, so it meets the change rather than
  // writing over it.
  const [moved, setMoved] = useState(0);
  const [writing, setWriting] = useState(0);
  const caughtUp = useRef(0);
  const ids = rows?.map((r) => r.id) ?? [];
  const look = () => setMoved((n) => n + 1);
  useLive({
    onChange: (changes) => { if (changes.some((c) => ids.includes(c.id) || ["created", "restored", "reparented"].includes(c.kind))) look(); },
    onRevoked: (gone) => { if (gone.some((id) => ids.includes(id))) look(); },
    onReload: look,
  }, ids);
  const held = editing !== null || renaming !== null || writing > 0;
  useEffect(() => {
    if (held || moved === caughtUp.current) return;
    let live = true;
    const timer = setTimeout(() => void attempt(loadChildrenAction(record.id)).then(({ data }) => {
      if (!live || !data) return;
      caughtUp.current = moved;
      // Pages past the first keep the rows they were loaded with; read each page again if lists grow that long.
      setLoaded((now) => {
        const more = data.more?.length && now && now.rows.length > data.rows.length ? now.rows.filter((r) => !data.rows.some((x) => x.id === r.id)) : [];
        return more.length ? { ...now!, ...data, rows: [...data.rows, ...more], more: now!.more, types: { ...now!.types, ...data.types }, readOnly: [...new Set([...(now!.readOnly ?? []), ...(data.readOnly ?? [])])] } : data;
      });
    }), 300);
    return () => { live = false; clearTimeout(timer); };
  }, [held, moved, record.id]);
  const groups = rows
    ? [...new Set(rows.map((r) => r.boardId))].map((boardId) => {
      const mine = rows.filter((r) => r.boardId === boardId);
      const t = loaded!.types[mine[0]!.objectTypeId]!;
      return { boardId, defs: t, cols: columnsOf(t, loaded!.headers?.[boardId]), rows: mine };
    })
    : [];
  const total = loaded?.total ?? rows?.length ?? initial.length;
  const status = groups.length === 1 ? rolesOf(groups[0]!.defs).status : undefined;
  const stages = status ? stagesOf(groups[0]!.defs, status) : [];
  const done = status && rows ? rows.filter((r) => stages.find((s) => s.key === r.values[status.key])?.category === "done").length : null;

  const open = (id: Id) => (e: MouseEvent) => {
    if (!onOpenRecord || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    onOpenRecord(id);
  };

  /** A closed editor hands the keyboard back to its cell (the popover is anchored to the cell, not its button). */
  function endEdit(k: string) {
    setEditing(null);
    requestAnimationFrame(() => {
      const now = document.activeElement;
      if (!now || now === document.body || !now.isConnected) anchors.current[k]?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    });
  }

  const patch = (next: RecordRow) => setLoaded((l) => (l ? { ...l, rows: l.rows.map((x) => (x.id === next.id ? next : x)) } : l));
  /**
   * One edit of a sub-item, shown at once. Its edits go out one after another, each on the version the last one
   * left: sent on the version drawn, a second quick edit was refused as somebody else's change.
   */
  const queue = useRef(new Map<Id, Promise<RecordRow>>());
  async function write(r: RecordRow, column: string, value: unknown) {
    const before = queue.current.get(r.id) ?? Promise.resolve(r);
    patch(patchRow(r, column, value));
    setWriting((n) => n + 1);
    const sent = before.then(async (at) => {
      const res = await attempt(api.saveCell({ recordId: r.id, expectedVersion: at.version, column, value }));
      return { res, ...settle(at, res) };
    });
    const left = sent.then((s) => s.row);
    queue.current.set(r.id, left);
    const out = await sent.finally(() => setWriting((n) => n - 1));
    if (queue.current.get(r.id) === left) { queue.current.delete(r.id); patch(out.row); }
    return out;
  }

  async function save(r: RecordRow, f: FieldDef, value: unknown) {
    endEdit(`${r.id}:${f.key}`);
    if (JSON.stringify(value ?? null) === JSON.stringify(r.values[f.key] ?? null)) return;
    const { res, toast: said } = await write(r, f.key, value);
    if (said) toast(said.message, { tone: said.tone });
    if (res.ok) setFlash({ key: `${r.id}:${f.key}` });
  }

  /**
   * A sub-item the viewer may change: on a board they can edit (else drawn read-only up front, not refused
   * after).
   */
  const mayEdit = (r: RecordRow) => canEdit && !r.archivedAt && !loaded?.readOnly?.includes(r.id);

  async function rename(r: RecordRow, text: string) {
    const to = text.replace(/\s+/g, " ").trim();
    if (!to) return setRenaming({ id: r.id, text, error: "A title can't be empty." });
    setRenaming(null);
    if (to === r.title) return;
    const { res } = await write(r, "title", to);
    if (!res.ok) return setRenaming({ id: r.id, text: to, error: res.code === "version_conflict" ? "Someone else changed this item while you were typing. Save again to keep your title." : res.error ?? "That wasn't saved." });
    setFlash({ key: `${r.id}:title` });
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-sub-rename="${r.id}"]`)?.focus({ preventScroll: true }));
  }

  const title = (r: { id: Id; displayId: string; title: string }, row?: RecordRow) => (
    <th scope="row" className="sx-sub-title" data-flash={flash?.key === `${r.id}:title` || undefined}>
      {row && renaming?.id === r.id ? (
        <SubTitleEditor initial={renaming.text ?? r.title} error={renaming.error} onSave={(t) => void rename(row, t)} onCancel={() => setRenaming(null)} />
      ) : (
        <span className="sx-sub-titlerow">
          <Link className="sx-sub-link" href={`/records/${r.id}`} onClick={open(r.id)} title={`${r.displayId} ${r.title}`}>
            <CornerDownRight size={14} strokeWidth={1.75} aria-hidden className="sx-sub-hook" />
            <span className="sx-sub-name">{r.title}</span>
          </Link>
          {row && mayEdit(row) && (
            <button type="button" className="sx-icon-btn-xs sx-sub-rename" data-sub-rename={r.id} aria-label={`Rename ${r.title}`} title="Rename"
              onClick={() => setRenaming({ id: r.id })}><Pencil size={14} strokeWidth={1.75} aria-hidden /></button>
          )}
        </span>
      )}
    </th>
  );

  return (
    <section className="sx-rec-section sx-subs-section" aria-label="Sub-items">
      <div className="sx-rec-h sx-subs-head">
        <h3>Sub-items</h3>
        {total > 0 && <span className="sx-rec-count">{total}</span>}
        {status && rows && rows.length === total && !loaded?.more?.length && rows.length > 0 && (
          <span className="sx-subs-progress" title={stages.map((s) => `${s.label}: ${rows.filter((r) => r.values[status.key] === s.key).length}`).join(" · ")}>
            <span className="sx-subs-dist" aria-hidden>
              {stages.map((s) => {
                const n = rows.filter((r) => r.values[status.key] === s.key).length;
                return n ? <span key={s.id} data-colour={s.colour} style={{ flexGrow: n }} /> : null;
              })}
            </span>
            {done !== null && <span className="sx-subs-done">{done} of {rows.length} done</span>}
          </span>
        )}
      </div>
      {groups.length === 0 && total > 0 && (
        <div className="sx-subs-scroll" aria-busy="true">
          <table className="sx-subs">
            <thead><tr><th scope="col">Item</th><th scope="col" className="sx-subs-skel-col"><span className="fx-sr-only">Loading</span></th></tr></thead>
            <tbody>{initial.map((r) => <tr key={r.id}>{title(r)}<td><Skeleton height={26} /></td></tr>)}</tbody>
          </table>
        </div>
      )}
      {groups.map((g) => (
        <div key={g.boardId} className="sx-subs-scroll">
          <table className="sx-subs" aria-label={groups.length > 1 ? g.defs.name : undefined}>
            <colgroup><col />{g.cols.map((f) => <col key={f.id} className="sx-subs-col" data-type={f.type} />)}</colgroup>
            <thead>
              <tr>
                <th scope="col">{groups.length > 1 ? g.defs.name : "Item"}</th>
                {g.cols.map((f) => <th key={f.id} scope="col">{f.name}</th>)}
              </tr>
            </thead>
            <tbody>
              {g.rows.map((r) => (
                <tr key={r.id} data-readonly={!mayEdit(r) || undefined}>
                  {title(r, r)}
                  {g.cols.map((f) => {
                    const k = `${r.id}:${f.key}`;
                    const editable = mayEdit(r) && isInlineEditable(f);
                    const value = <FieldValue field={f} value={r.values[f.key] ?? null} defs={g.defs} people={people} teams={teams} cell />;
                    return (
                      <td key={f.id} ref={(el) => { anchors.current[k] = el; }} data-type={f.type} data-flash={flash?.key === k || undefined}>
                        {editable ? (
                          <button type="button" className="sx-sub-cell" aria-haspopup="listbox" aria-expanded={editing === k}
                            onClick={() => setEditing(editing === k ? null : k)}><span className="fx-sr-only">{f.name} of {r.title}: </span>{value}</button>
                        ) : <span className="sx-sub-cell">{value}</span>}
                        {editing === k && (
                          <FloatingEditor anchorRef={{ current: anchors.current[k] ?? null }} label={`Edit ${f.name}`} onCancel={() => endEdit(k)}>
                            <FieldEditor field={f} value={r.values[f.key] ?? null} defs={g.defs} people={people} teams={teams}
                              onCommit={(v) => void save(r, f, v)} onCancel={() => endEdit(k)} />
                          </FloatingEditor>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {failed !== null && !loaded && <LoadFailed what="Sub-items" why={failed} onRetry={() => setTick((t) => t + 1)} />}
      {!!loaded?.more?.length && <button type="button" className="fx-btn fx-btn-sm" disabled={paging} onClick={() => void showMore()}>Show more sub-items</button>}
      {api.createRecord && subBoards.length > 0 && canEdit && (
        <AddSubRecord record={record} boards={subBoards} create={api.createRecord}
          onAdded={(r) => { setTick((t) => t + 1); onAdded(r); }} />
      )}
      {total === 0 && !(api.createRecord && subBoards.length > 0 && canEdit) && <p className="wl-muted sx-rec-none">No sub-items.</p>}
    </section>
  );
}

/** Escape puts the title back and keeps the card open. */
function SubTitleEditor({ initial, error, onSave, onCancel }: { initial: string; error?: string; onSave: (t: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(initial);
  const done = useRef(false);
  return (
    <span className="sx-sub-rename-box">
      <input className="fx-input fx-input-sm" aria-label="Sub-item title" value={text} maxLength={500} autoFocus
        aria-invalid={!!error || undefined} aria-describedby={error ? "sx-sub-rename-error" : undefined}
        onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); done.current = true; onSave(text); }
          else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done.current = true; onCancel(); }
        }}
        onBlur={() => { if (!done.current) { done.current = true; if (text.trim() && text.trim() !== initial) onSave(text); else onCancel(); } }} />
      {error && <span id="sx-sub-rename-error" className="sx-prop-error" role="alert">{error}</span>}
    </span>
  );
}

function AddSubRecord({ record, boards, create, onAdded }: {
  record: RecordRow; boards: RecordCardData["subBoards"]; create: NonNullable<RecordCardApi["createRecord"]>; onAdded: (row: RecordRow) => void;
}) {
  const [board, setBoard] = useState(boards[0]!.key);
  const [title, setTitle] = useState("");
  const input = useRef<HTMLInputElement>(null);
  // The box empties as it sends, so the next one can be typed while this one is added.
  async function add() {
    const sent = title.trim();
    setTitle("");
    input.current?.focus();
    const res = await attempt(create({ board, title: sent, parentId: record.id }));
    if (res.ok && res.data) { toast(`${res.data.displayId} added under ${record.displayId}.`, { tone: "success" }); return onAdded(res.data); }
    setTitle((now) => now || sent);
    toast(`“${sent}” wasn't added.`, { tone: "danger", description: res.error });
  }
  const typeName = boards.find((b) => b.key === board)!.typeName.toLowerCase();
  return (
    <form className="sx-sub-add" aria-label="Add a sub-record" onSubmit={(e) => { e.preventDefault(); if (title.trim()) void add(); }}>
      <Plus size={16} strokeWidth={1.75} aria-hidden className="sx-sub-add-plus" />
      <input ref={input} className="sx-sub-add-input" aria-label="New sub-record title" placeholder={`Add a ${typeName}`}
        value={title} maxLength={500} onChange={(e) => setTitle(e.target.value)}
        // Escape drops what was typed here and leaves the card open; on an empty box it closes the card as anywhere
        // else.
        onKeyDown={(e) => { if (e.key === "Escape" && title) { e.preventDefault(); e.stopPropagation(); setTitle(""); } }} />
      {boards.length > 1 && (
        <Select className="fx-input-sm" aria-label="Sub-record board" value={board} onChange={(e) => setBoard(e.target.value)}>
          {boards.map((b) => <option key={b.key} value={b.key}>{b.name}</option>)}
        </Select>
      )}
      {title.trim() && <button type="submit" className="fx-btn fx-btn-primary fx-btn-xs">{`Add ${typeName}`}</button>}
    </form>
  );
}
