"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { toast } from "@/packages/brand/react/Toaster";
import { ArrowDown, ArrowUp, Archive, GripVertical, Plus, RotateCcw } from "lucide-react";
import { CHIP_COLOURS } from "@/lib/core/fields/colours";
import type { FieldDef, ObjectTypeDef } from "@/lib/core/types";
import { fieldKey } from "@/lib/ui/keys";
import { labelEditOps, labelEditSummary, labelsOf, nextColour, type Label } from "@/lib/ui/inplace";
import { ICON_SM } from "@/components/ui/icons";
import { cloneWithValues } from "@/components/dnd/dom";
import { useSortable } from "@/components/dnd/sortable";
import { moved } from "@/lib/ui/sortable";
import { useConfigure, verb } from "./useConfigure";

/**
 * Apply sends ONE change set. A refusal (a label a running automation still uses) is shown here and the edits
 * stay, so nothing is lost.
 */

import type { LabelsApi } from "./labels-context";
export { LabelsProvider, useLabels, type LabelsApi } from "./labels-context";

/** Mounted inside a ConfigureProvider. */
export function useBoardLabels(defs: ObjectTypeDef): LabelsApi {
  const { change, instant, canPropose } = useConfigure();
  return {
    defs, instant: instant.type,
    async create(f, label) {
      if (!canPropose) return null;
      const name = label.trim();
      const ops = f.type === "status"
        ? [{ op: "create_stage", objectType: defs.key, field: f.key, key: fieldKey(name, (defs.stages.get(f.id) ?? []).map((s) => s.key)), label: name, colour: nextColour(labelsOf(defs, f)), category: "open" }]
        : labelEditOps(defs, f, labelsOf(defs, f), [...labelsOf(defs, f), { id: null, label: name, colour: nextColour(labelsOf(defs, f)), archived: false }]);
      const out = await change(ops, { summary: `Added label ${name} to ${f.name}` });
      if (out.status !== "applied") return null;
      return f.type === "status" ? (ops[0]!.key as string) : name;
    },
    save: (f, before, after) => change(labelEditOps(defs, f, before, after), { summary: labelEditSummary(f, before, after), quiet: true }),
  };
}

const CATEGORIES: Array<[NonNullable<Label["category"]>, string]> = [["open", "Open"], ["waiting", "Waiting"], ["done", "Done"], ["cancelled", "Cancelled"]];

/** A new label has no id yet, and a drag needs one. */
type Row = Label & { uid: string };
let added = 0;

export function LabelEditor({ field, api, onDone }: { field: FieldDef; api: LabelsApi; onDone: () => void }) {
  const before = labelsOf(api.defs, field);
  const [rows, setRows] = useState<Row[]>(() => before.map((l, i) => ({ ...l, uid: l.id ?? `new-${i}` })));
  const [fresh, setFresh] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [palette, setPalette] = useState<number | null>(null);
  const sort = useSortable({
    kind: "sx-label-row", ids: rows.map((r) => r.uid), axis: "vertical",
    // The lifted label keeps its fill: the editor's own styles hang off its container, so the copy wears it too.
    build: (_uid, el) => { const w = document.createElement("div"); w.className = "sx-labels sx-label-lift"; w.style.width = `${el.offsetWidth}px`; w.append(cloneWithValues(el)); return w; },
    onMove: (uid, to) => { setRows((rs) => { const at = moved(rs.map((r) => r.uid), uid, to); return at.map((u) => rs.find((r) => r.uid === u)!); }); },
  });
  const status = field.type === "status";
  const set = (i: number, patch: Partial<Label>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i: number, to: number) => setRows((rs) => {
    if (to < 0 || to >= rs.length) return rs;
    const next = [...rs];
    const [x] = next.splice(i, 1);
    next.splice(to, 0, x!);
    return next;
  });
  function add() {
    const t = fresh.trim();
    if (!t || rows.some((r) => !r.archived && r.label.trim().toLowerCase() === t.toLowerCase())) return;
    setRows((rs) => [...rs, { id: null, uid: `added-${++added}`, label: t, colour: nextColour(rs), archived: false, ...(status ? { category: "open" as const } : {}) }]);
    setFresh("");
  }
  // A click away applies what changed, with a toast if it's refused, as the editor is gone. A label without a
  // name is refused in place.
  const done = useRef(false);
  const out = () => rows.map(({ uid: _uid, ...l }) => l);
  const unnamed = rows.some((r) => !r.archived && !r.label.trim());
  const latest = useRef({ rows: out(), before, unnamed });
  latest.current = { rows: out(), before, unnamed };
  useEffect(() => () => {
    const { rows: after, before: was, unnamed: blank } = latest.current;
    if (done.current || blank || JSON.stringify(after) === JSON.stringify(was)) return;
    done.current = true;
    void api.save(field, was, after).then((o) => { if (o.status === "error") toast(o.error ?? "The labels weren't changed.", { tone: "danger", duration: 9_000 }); });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  async function apply() {
    if (unnamed) return setError("Every label needs a name. Type one, or archive the label.");
    if (JSON.stringify(out()) === JSON.stringify(before)) { done.current = true; return onDone(); }
    setBusy(true);
    setError(null);
    const res = await api.save(field, before, out());
    setBusy(false);
    if (res.status === "error") return setError(res.error ?? "That didn't go through.");
    done.current = true;
    onDone();
  }
  const leave = () => { done.current = true; onDone(); };
  const stop = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); leave(); } };

  return (
    <div className="sx-labels" onKeyDown={stop} role="group" aria-label={`${field.name} labels`}>
      <p className="sx-labels-title">{field.name} labels</p>
      <ol ref={sort.listRef} className="sx-labels-list" data-sorting={sort.sorting || undefined}>
        {rows.map((r, i) => (
          <li key={r.uid} className="sx-label-row" data-colour={r.colour} data-archived={r.archived || undefined} {...sort.item(r.uid)}>
            <span ref={sort.handle(r.uid)} className="sx-label-grip" aria-hidden="true">
              <GripVertical {...ICON_SM} />
            </span>
            <button type="button" className="sx-swatch" data-colour={r.colour} aria-label={`Colour of ${r.label || "the new label"}: ${r.colour}`} aria-expanded={palette === i}
              onClick={() => setPalette(palette === i ? null : i)} disabled={r.archived} />
            <input className="sx-label-input" aria-label={`Label ${i + 1}`} value={r.label} maxLength={200} disabled={r.archived}
              aria-invalid={!r.archived && !r.label.trim() && !!error ? true : undefined}
              onChange={(e) => { set(i, { label: e.target.value }); setError(null); }}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); void apply(); } }} />
            {status && (() => {
              // One press steps through the categories (open → waiting → done → cancelled): no nested picker inside the picker.
              const at = Math.max(0, CATEGORIES.findIndex(([v]) => v === (r.category ?? "open")));
              const [, name] = CATEGORIES[at]!;
              const [nextV, nextName] = CATEGORIES[(at + 1) % CATEGORIES.length]!;
              return (
                <button type="button" className="sx-label-cat" data-cat={r.category ?? "open"} disabled={r.archived}
                  aria-label={`${r.label || "New label"} counts as ${name}. Press for ${nextName}.`} title={`Counts as ${name.toLowerCase()} (press to change)`}
                  onClick={() => set(i, { category: nextV })}>{name}</button>
              );
            })()}
            <span className="sx-label-tools">
              <button type="button" className="sx-icon-btn sx-icon-btn-xs" aria-label={`Move ${r.label} up`} disabled={i === 0} onClick={() => move(i, i - 1)}><ArrowUp {...ICON_SM} aria-hidden /></button>
              <button type="button" className="sx-icon-btn sx-icon-btn-xs" aria-label={`Move ${r.label} down`} disabled={i === rows.length - 1} onClick={() => move(i, i + 1)}><ArrowDown {...ICON_SM} aria-hidden /></button>
              {r.id === null
                ? <button type="button" className="sx-icon-btn sx-icon-btn-xs" aria-label={`Remove ${r.label}`} onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}><Archive {...ICON_SM} aria-hidden /></button>
                : <button type="button" className="sx-icon-btn sx-icon-btn-xs" aria-label={`${r.archived ? "Restore" : "Archive"} ${r.label}`} title={r.archived ? "Restore" : "Archive: records keep it, nobody can pick it"}
                  onClick={() => set(i, { archived: !r.archived })}>{r.archived ? <RotateCcw {...ICON_SM} aria-hidden /> : <Archive {...ICON_SM} aria-hidden />}</button>}
            </span>
            {palette === i && (
              <div className="sx-palette" role="radiogroup" aria-label={`Colour of ${r.label}`}>
                {CHIP_COLOURS.map((c) => (
                  <button key={c} type="button" role="radio" aria-checked={r.colour === c} aria-label={c} className="sx-swatch" data-colour={c}
                    onClick={() => { set(i, { colour: c }); setPalette(null); }} />
                ))}
              </div>
            )}
          </li>
        ))}
      </ol>
      <div className="sx-label-new">
        <Plus {...ICON_SM} aria-hidden />
        <input aria-label="New label" placeholder="New label" value={fresh} maxLength={200} onChange={(e) => setFresh(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); add(); } }} />
      </div>
      {error && <p className="sx-labels-error" role="alert">{error}</p>}
      <div className="sx-picker-foot">
        <span className="sx-picker-count">{api.instant ? "Applies to every record at once" : "Sent to the board's owner to approve"}</span>
        <span className="wl-spacer" />
        <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={leave} disabled={busy}>Cancel</button>
        <button type="button" className="fx-btn fx-btn-primary fx-btn-xs" onClick={() => void apply()} disabled={busy}>{busy ? "Saving…" : verb(api.instant, "Apply")}</button>
      </div>
    </div>
  );
}
