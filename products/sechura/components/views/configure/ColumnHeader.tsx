"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowDownWideNarrow, ArrowLeftToLine, ArrowRightToLine, ArrowUpNarrowWide, BellRing, CalendarClock, Check, ChevronDown, CircleDot, Copy, EyeOff, Info, ListFilter, Lock, Pencil, Plus,
  Palette, Replace, Rows3, Settings2, Sigma, Sparkles, Trash2, Type, UserCheck,
} from "lucide-react";
import type { ObjectTypeDef } from "@/lib/core/types";
import { summaryFits, type SummaryKind } from "@/lib/core/views/types";
import { GROUPABLE, SORTABLE } from "@/lib/ui/filter-facets";
import { convertTargets } from "@/lib/ui/inplace";
import { kindLabel } from "@/lib/ui/board-builder";
import { MenuItem, Popover, PopoverContent, PopoverTrigger, Tooltip } from "@/packages/brand/react/Popover";
import { LazyMenu } from "./Lazy";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { SUBMIT_CHORD_ARIA, SubmitChordHint, useChordFormSubmit } from "@/packages/brand/react/submit-chord";
import { ICON_SM } from "@/components/ui/icons";
import type { Column } from "@/components/views/table/columns";
import { nounsOf } from "@/lib/core/roles";
import { attrLabelOp, columnMeaning, deadlineOp, mainStatusOp, myWorkToggleOp, notifyToggleOp, nounsOp, statusFieldsOf } from "@/lib/ui/meaning";
import dynamic from "next/dynamic";
import { kindIcon } from "./kinds";
// The column center loads when a picker opens, not with the board (first paint is budgeted).
const ColumnTypePicker = dynamic(() => import("./ColumnTypePicker").then((m) => m.ColumnTypePicker), { ssr: false });
const ColumnPermissions = dynamic(() => import("./ColumnPermissions").then((m) => m.ColumnPermissions), { ssr: false });
const LabelEditor = dynamic(() => import("./LabelEditor").then((m) => m.LabelEditor), { ssr: false });
import { useLabels } from "./labels-context";
import { useConfigure, verb } from "./useConfigure";
import { InlineError, inlineResult, useInlineEdit } from "@/components/ui/inline-edit";

/**
 * Edits to the column go through useConfigure (applied or proposed); sort, filter, group and hide are view
 * state, the person's own until Save view.
 */
export interface HeaderApi {
  defs: ObjectTypeDef;
  columns: readonly string[];
  footer: ReadonlyMap<string, SummaryKind>;
  grouped: boolean;
  onSort: (key: string, dir: "asc" | "desc") => void;
  onGroup: (key: string) => void;
  onHide: (key: string) => void;
  onFilterBy: (key: string) => void;
  onMove: (key: string, before: string | null) => void;
  onFooter: (key: string, kind: SummaryKind) => void;
  /** Add a column of `type` after `after` (the "+" and "Add column to the right"); resolves to its key when applied. */
  onAdd: (type: string, after: string | null) => Promise<string | null>;
  onSettings: (key: string) => void;
  /** The count first, then a person asks. */
  onAiRun?: (key: string) => void;
  /** The view half of an edit that also changes the view (its columns): undefined on a personal view. */
  viewFor: (patch: { columns?: string[] }) => { key: string; patch: { columns?: string[] } } | undefined;
  /** Changes whenever the board re-reads (the page data): optimistic names give way to the server's then. */
  version: unknown;
  renaming: string | null;
  setRenaming: (key: string | null) => void;
}

const FOOTER_LABEL: Record<SummaryKind, string> = { none: "Nothing", sum: "Sum", avg: "Average", min: "Minimum", max: "Maximum", count: "Count of values", distribution: "Label split", span: "Date span" };

export function ColumnHeader({ col, api }: { col: Column; api: HeaderApi }) {
  const { change, instant, canPropose } = useConfigure();
  const confirm = useConfirm();
  const f = col.field;
  const anchor = useRef<HTMLSpanElement>(null);
  const [panel, setPanel] = useState<null | "type" | "add" | "footer" | "describe" | "labels" | "deadline" | "nouns">(null);
  const labels = useLabels();
  const [perms, setPerms] = useState(false);
  const [desc, setDesc] = useState(f?.description ?? "");
  const typeKey = api.defs.key;
  const configurable = !!f && canPropose;
  const attr = !f && (col.key === "title" || col.key === "number") ? col.key : null;
  const renamable = configurable || (!!attr && canPropose);
  const meaning = f ? columnMeaning(api.defs, f) : null;
  const statuses = statusFieldsOf(api.defs);
  const isDate = !!f && ["date", "datetime", "date_range"].includes(f.type) && !!f.columnName;
  const isPerson = !!f && (f.type === "person" || f.type === "people");
  const nouns = nounsOf(api.defs);
  const [one, setOne] = useState(nouns.one);
  const [many, setMany] = useState(nouns.many);
  const sortable = f ? SORTABLE.includes(f.type) : true;
  const groupable = !!f && GROUPABLE.includes(f.type) && !!f.columnName;
  const at = api.columns.indexOf(col.key);
  const targets = f ? convertTargets(f) : [];

  const name = useInlineEdit({
    value: col.label, version: api.version, required: true, emptyMessage: "A column needs a name. Type one, or press Escape.",
    onSave: async (n) => (f ? inlineResult(await change([{ op: "update_field", objectType: typeKey, key: f.key, set: { name: n } }], { summary: `Renamed ${f.name} to ${n}`, toastId: `column:${f.key}`, quiet: true }))
      : attr ? inlineResult(await change([attrLabelOp(api.defs, attr, n)], { summary: `Renamed the ${col.label} column to ${n}`, toastId: `column:${attr}`, quiet: true }))
      : { status: "refused" }),
  });
  const nameBtn = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (api.renaming !== col.key || !f) return;
    api.setRenaming(null);
    name.start(nameBtn.current);
  }, [api.renaming]); // eslint-disable-line react-hooks/exhaustive-deps
  async function convert(to: string) {
    setPanel(null);
    if (!f) return;
    // A free-text column made a dropdown takes its options from the values it holds: an empty list.
    await change([{ op: "convert_field", objectType: typeKey, key: f.key, toType: to, ...(to === "select" && !["multi_select", "tags"].includes(f.type) ? { options: { choices: [] } } : {}) }],
      { summary: `Changed ${f.name} from ${kindLabel(f.type)} to ${kindLabel(to)}` });
  }
  async function remove() {
    if (!f) return;
    const ok = await confirm({ title: `Delete ${f.name}?`, message: instant.type ? "The column goes from every view of this board. Its values are kept, and Undo or the board's history brings it back." : `This proposes deleting it; ${"the board's owner"} decides.`, confirmLabel: instant.type ? "Delete column" : "Propose", tone: "danger" });
    if (ok) await change([{ op: "archive_field", objectType: typeKey, key: f.key }], { summary: `Deleted column ${f.name}` });
  }
  async function duplicate() {
    if (!f) return;
    const { duplicateColumnOps, insertColumn } = await import("@/lib/ui/inplace");
    const d = duplicateColumnOps(api.defs, f);
    await change(d.ops, { summary: `Duplicated ${f.name}`, view: api.viewFor({ columns: insertColumn(api.columns, d.key, f.key) }) });
  }
  async function describe() {
    setPanel(null);
    if (!f || (desc.trim() || null) === (f.description ?? null)) return;
    await change([{ op: "update_field", objectType: typeKey, key: f.key, set: { description: desc.trim() || null } }], { summary: desc.trim() ? `Described ${f.name}` : `Removed ${f.name}'s description` });
  }
  async function mean(op: Record<string, unknown>, summary: string) {
    setPanel(null);
    await change([op], { summary });
  }
  async function saveNouns() {
    const op = nounsOp(api.defs, one, many);
    setPanel(null);
    if (op) await change([op], { summary: `Called them ${one.trim() || nouns.one} and ${many.trim() || nouns.many}` });
  }
  const chord = useChordFormSubmit(true);
  const closeDescribe = () => { setDesc(f?.description ?? ""); setPanel(null); requestAnimationFrame(() => nameBtn.current?.focus()); };
  const Icon = f ? kindIcon(f.type) : null;
  const footerKinds = f ? (["sum", "avg", "min", "max", "count", "distribution", "span", "none"] as SummaryKind[]).filter((k) => summaryFits(f, k)) : [];

  return (
    <>
      {Icon && <Icon {...ICON_SM} aria-hidden className="sx-head-kind" />}
      {name.editing ? (
        <span className="sx-inline sx-head-edit">
          <input className="sx-head-input" aria-label={`Rename ${col.label}`} maxLength={200} {...name.field} />
          <InlineError edit={name} />
        </span>
      ) : renamable ? (
        <button type="button" ref={(el) => { nameBtn.current = el; name.homeRef(el); }} className="sx-head-label sx-head-rename" data-flash={name.flash || undefined}
          title={`${name.shown} (${instant.type ? "click to rename" : "click to propose a new name"})`} onClick={() => name.start()}>{name.shown}</button>
      ) : <span className="sx-head-label" title={col.label}>{col.label}</span>}
      {f?.description && (
        <Tooltip content={f.description}><span className="sx-head-info" tabIndex={0} aria-label={`About ${col.label}: ${f.description}`}><Info {...ICON_SM} aria-hidden /></span></Tooltip>
      )}
      {f?.readOnly && (
        <Tooltip content="You can see this column, but its permissions keep you from changing it">
          <span className="sx-head-info" tabIndex={0} aria-label={`${col.label} is read only for you`}><Lock {...ICON_SM} aria-hidden /></span>
        </Tooltip>
      )}
      {panel !== null && <span ref={anchor} className="sx-head-anchor" aria-hidden="true" />}
      <LazyMenu className="sx-head-menu" label={`${col.label} column options`} icon={<ChevronDown {...ICON_SM} aria-hidden />} align="end" panelClass="sx-col-menu">
          {configurable && <>
            <MenuItem onSelect={() => name.start(nameBtn.current)}><Pencil {...ICON_SM} aria-hidden />{verb(instant.type, "Rename")}</MenuItem>
            <MenuItem onSelect={() => { setDesc(f!.description ?? ""); setPanel("describe"); }}><Info {...ICON_SM} aria-hidden />{f!.description ? "Edit description" : "Add description"}</MenuItem>
            {(f!.type === "status" || f!.type === "select") && labels && labels.defs.id === api.defs.id && (
              <MenuItem onSelect={() => setPanel("labels")}><Palette {...ICON_SM} aria-hidden />Edit labels</MenuItem>
            )}
            <MenuItem onSelect={() => api.onSettings(col.key)}><Settings2 {...ICON_SM} aria-hidden />{f!.type === "ai" ? "AI column settings" : "Settings"}</MenuItem>
            {f!.type === "ai" && api.onAiRun && <MenuItem onSelect={() => api.onAiRun!(col.key)}><Sparkles {...ICON_SM} aria-hidden />Run on records…</MenuItem>}
            <MenuItem onSelect={() => setPerms(true)}><Lock {...ICON_SM} aria-hidden />Permissions</MenuItem>
            {f!.type === "status" && !!f!.columnName && (meaning!.mainStatus
              ? <MenuItem aria-label={`${col.label} is the main status`}><CircleDot {...ICON_SM} aria-hidden />The main status<Check {...ICON_SM} aria-hidden className="sx-menu-on" /></MenuItem>
              : <MenuItem onSelect={() => void mean(mainStatusOp(api.defs, f!), `Made ${f!.name} the main status`)}><CircleDot {...ICON_SM} aria-hidden />{verb(instant.type, "Use as the main status")}</MenuItem>)}
            {isDate && (meaning!.deadline
              ? <MenuItem onSelect={() => { if (statuses.length > 1) setPanel("deadline"); }} aria-label={`${col.label} is the deadline, tracked against ${meaning!.trackedBy?.name ?? "no status"}${statuses.length > 1 ? ": change" : ""}`}>
                  <CalendarClock {...ICON_SM} aria-hidden />Deadline, tracked against {meaning!.trackedBy?.name ?? "no status"}<Check {...ICON_SM} aria-hidden className="sx-menu-on" />
                </MenuItem>
              : <MenuItem onSelect={() => (statuses.length > 1 ? setPanel("deadline") : void mean(deadlineOp(api.defs, f!), `Made ${f!.name} the deadline`))}><CalendarClock {...ICON_SM} aria-hidden />{verb(instant.type, "Use as the deadline")}</MenuItem>)}
            {isPerson && (
              <MenuItem onSelect={() => void mean(myWorkToggleOp(api.defs, f!), meaning!.myWork ? `${f!.name} no longer counts for My Work` : `${f!.name} counts for My Work`)}
                aria-label={`Counts for My Work: ${meaning!.myWork ? "on" : "off"}`}>
                <UserCheck {...ICON_SM} aria-hidden />Counts for My Work{meaning!.myWork && <Check {...ICON_SM} aria-hidden className="sx-menu-on" />}
              </MenuItem>
            )}
            {isPerson && (
              <MenuItem onSelect={() => void mean(notifyToggleOp(api.defs, f!), meaning!.notifies ? `${f!.name} no longer tells people they were assigned` : `${f!.name} tells people when they're assigned`)}
                aria-label={`Notify when assigned: ${meaning!.notifies ? "on" : "off"}`}>
                <BellRing {...ICON_SM} aria-hidden />Notify when assigned{meaning!.notifies && <Check {...ICON_SM} aria-hidden className="sx-menu-on" />}
              </MenuItem>
            )}
            {targets.length > 0 && <MenuItem onSelect={() => setPanel("type")}><Replace {...ICON_SM} aria-hidden />Change type</MenuItem>}
            <MenuItem onSelect={() => void duplicate()}><Copy {...ICON_SM} aria-hidden />{verb(instant.type, "Duplicate")}</MenuItem>
            <MenuItem onSelect={() => setPanel("add")}><Plus {...ICON_SM} aria-hidden />Add column to the right</MenuItem>
            <div role="separator" className="fx-menu-sep" />
          </>}
          {attr && canPropose && <>
            <MenuItem onSelect={() => name.start(nameBtn.current)}><Pencil {...ICON_SM} aria-hidden />{verb(instant.type, "Rename")}</MenuItem>
            {attr === "title" && <MenuItem onSelect={() => { setOne(nouns.one); setMany(nouns.many); setPanel("nouns"); }}><Type {...ICON_SM} aria-hidden />{verb(instant.type, "Name the items")}</MenuItem>}
            <div role="separator" className="fx-menu-sep" />
          </>}
          {at > 0 && api.columns[at - 1] !== "title" && <MenuItem onSelect={() => api.onMove(col.key, api.columns[at - 1]!)}><ArrowLeftToLine {...ICON_SM} aria-hidden />Move left</MenuItem>}
          {at >= 0 && at < api.columns.length - 1 && col.key !== "title" && <MenuItem onSelect={() => api.onMove(col.key, api.columns[at + 2] ?? null)}><ArrowRightToLine {...ICON_SM} aria-hidden />Move right</MenuItem>}
          {sortable && <MenuItem onSelect={() => api.onSort(col.key, "asc")}><ArrowUpNarrowWide {...ICON_SM} aria-hidden />Sort ascending</MenuItem>}
          {sortable && <MenuItem onSelect={() => api.onSort(col.key, "desc")}><ArrowDownWideNarrow {...ICON_SM} aria-hidden />Sort descending</MenuItem>}
          {f && <MenuItem onSelect={() => api.onFilterBy(col.key)}><ListFilter {...ICON_SM} aria-hidden />Filter by {col.label}</MenuItem>}
          {groupable && <MenuItem onSelect={() => api.onGroup(col.key)}><Rows3 {...ICON_SM} aria-hidden />Group by {col.label}</MenuItem>}
          {api.grouped && footerKinds.length > 1 && <MenuItem onSelect={() => setPanel("footer")}><Sigma {...ICON_SM} aria-hidden />Group footer: {FOOTER_LABEL[api.footer.get(col.key) ?? "none"]}</MenuItem>}
          {col.key !== "title" && <MenuItem onSelect={() => api.onHide(col.key)}><EyeOff {...ICON_SM} aria-hidden />Hide column</MenuItem>}
          {configurable && <MenuItem tone="danger" onSelect={() => void remove()}><Trash2 {...ICON_SM} aria-hidden />{verb(instant.type, "Delete column")}</MenuItem>}
      </LazyMenu>
      {perms && f && <ColumnPermissions field={f} defs={api.defs} onClose={() => setPerms(false)} />}
      {panel !== null && <Popover open onOpenChange={(o) => { if (!o) { if (panel === "describe") void describe(); else setPanel(null); } }} anchorRef={anchor}>
        <PopoverContent align="start" className="sx-col-panel" aria-label={panel === "type" ? `Change ${col.label} to` : panel === "add" ? "Add a column" : panel === "footer" ? "Group footer" : panel === "labels" ? `${col.label} labels` : panel === "deadline" ? `Track ${col.label} against` : panel === "nouns" ? "Name the items" : "Description"}>
          {panel === "deadline" && f && (
            <>
              <p className="sx-panel-note">The deadline is met once this status is done or cancelled: My Work and Home count it as late until then.</p>
              <ul role="listbox" aria-label={`Track ${col.label} against`} className="sx-picker-list">
                {statuses.map((s) => {
                  const pick = () => void mean(deadlineOp(api.defs, f, s), `Made ${f.name} the deadline, tracked against ${s.name}`);
                  const on = meaning!.deadline && meaning!.trackedBy?.id === s.id;
                  return (
                    <li key={s.id} role="option" aria-selected={on} className="sx-picker-option" tabIndex={0}
                      onClick={pick} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } }}>
                      <span className="sx-picker-label">{s.name}</span>{on && <Check {...ICON_SM} aria-hidden className="sx-picker-check" />}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {panel === "nouns" && (
            <form className="sx-describe" onSubmit={(e) => { e.preventDefault(); void saveNouns(); }}
              onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setPanel(null); } else chord(e); }}>
              <p className="sx-panel-note">What one record on this board is called, and many. Every board of this type uses them.</p>
              <label className="sx-field-label" htmlFor={`noun-one-${col.key}`}>One</label>
              <input id={`noun-one-${col.key}`} className="fx-input" maxLength={200} autoFocus data-autofocus="" value={one} onChange={(e) => setOne(e.target.value)} />
              <label className="sx-field-label" htmlFor={`noun-many-${col.key}`}>Many</label>
              <input id={`noun-many-${col.key}`} className="fx-input" maxLength={200} value={many} onChange={(e) => setMany(e.target.value)} />
              <div className="sx-describe-foot">
                <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => setPanel(null)}>Cancel</button>
                <button type="submit" className="fx-btn fx-btn-primary fx-btn-sm" aria-keyshortcuts={SUBMIT_CHORD_ARIA}>{verb(instant.type, "Save")}<SubmitChordHint className="fx-kbd" /></button>
              </div>
            </form>
          )}
          {panel === "labels" && f && labels && <LabelEditor field={f} api={labels} onDone={() => setPanel(null)} />}
          {panel === "type" && (
            <>
              <p className="sx-panel-note">Values are converted where they fit. A big or lossy change shows what happens first.</p>
              <ColumnTypePicker label={`Change ${col.label} to`} only={targets} onPick={(t) => void convert(t)} onCancel={() => setPanel(null)} />
            </>
          )}
          {panel === "add" && <ColumnTypePicker label="Add a column" onPick={(t) => { setPanel(null); void api.onAdd(t, col.key); }} onCancel={() => setPanel(null)} />}
          {panel === "footer" && (
            <ul role="listbox" aria-label="Group footer" className="sx-picker-list">
              {footerKinds.map((k) => (
                <li key={k} role="option" aria-selected={(api.footer.get(col.key) ?? "none") === k} className="sx-picker-option" tabIndex={0}
                  onClick={() => { setPanel(null); api.onFooter(col.key, k); }} onKeyDown={(e) => { if (e.key === "Enter") { setPanel(null); api.onFooter(col.key, k); } }}>
                  <span className="sx-picker-label">{FOOTER_LABEL[k]}</span>
                </li>
              ))}
            </ul>
          )}
          {panel === "describe" && (
            <form className="sx-describe" onSubmit={(e) => { e.preventDefault(); void describe(); }}
              onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeDescribe(); } else chord(e); }}>
              <label className="sx-field-label" htmlFor={`desc-${col.key}`}>What {col.label} is for</label>
              <textarea id={`desc-${col.key}`} className="fx-input" rows={3} maxLength={500} autoFocus data-autofocus="" value={desc} onChange={(e) => setDesc(e.target.value)} />
              <div className="sx-describe-foot">
                <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={closeDescribe}>Cancel</button>
                <button type="submit" className="fx-btn fx-btn-primary fx-btn-sm" aria-keyshortcuts={SUBMIT_CHORD_ARIA}>{verb(instant.type, "Save")}<SubmitChordHint className="fx-kbd" /></button>
              </div>
            </form>
          )}
        </PopoverContent>
      </Popover>}
    </>
  );
}

export function AddColumnButton({ onAdd }: { onAdd: (type: string) => void }) {
  const { instant } = useConfigure();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <span className="sx-add-col-wrap">
        {/* PopoverTrigger owns its button; the Tooltip names it on hover. */}
        <AddTrigger label={instant.type ? "New column" : "Propose a column"} />
      </span>
      <PopoverContent align="end" className="sx-col-panel" aria-label="Add a column">
        <ColumnTypePicker label="Add a column" onPick={(t) => { setOpen(false); onAdd(t); }} onCancel={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

function AddTrigger({ label }: { label: string }) {
  // The column center's code loads as the pointer arrives, so the press opens it at once.
  return <PopoverTrigger className="sx-add-col" aria-label={label} title={label} onPointerEnter={() => void import("./ColumnTypePicker")} onFocus={() => void import("./ColumnTypePicker")}><Plus size={16} strokeWidth={1.75} aria-hidden /></PopoverTrigger>;
}
