"use client";

import { Alert } from "@/packages/brand/react/Notice";
import { Select } from "@/packages/brand/react/controls";
import { useState } from "react";
import type { FieldDef, ObjectTypeDef } from "@/lib/core/types";
import { FORM_FIELD_TYPES, mainStatus, type BoardView, type CardSize, type ChartType, type ViewDefinition, type ViewKind } from "@/lib/core/views/types";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { ICONS } from "./ViewBar";

/** The server validates the definition against the type (validateViewDefinition). */
export interface NewView { key: string; name: string; kind: ViewKind; definition: ViewDefinition }
type Choices = {
  start: string; end: string; dep: string; group: string; chart: ChartType; agg: string; measure: string; fields: string[]; status: string;
  person: string; when: string; effort: string; row: string; slot: string; length: string;
  /** A gallery's cover field ("" for none) and card size. */
  cover: string; size: CardSize;
};

const live = (defs: ObjectTypeDef) => defs.fields.filter((f) => !f.archivedAt && !f.conversionId);
export const datedFields = (defs: ObjectTypeDef) => live(defs).filter((f) => ["date", "datetime", "date_range"].includes(f.type));
export const dependencyFields = (defs: ObjectTypeDef) => live(defs).filter((f) => (f.type === "link" || f.type === "dependency") && !f.options.inverseOf && f.options.targetObjectTypeId === defs.id);
// The registry imports node:crypto, so the client names the types (same sets as validateViewDefinition / isGroupable).
const NUMBER_TYPES = ["number", "currency", "percent", "duration", "rating"];
const UNGROUPABLE = ["date_range", "signature", "location", "long_text"];
const numberFields = (defs: ObjectTypeDef) => live(defs).filter((f) => f.columnName && NUMBER_TYPES.includes(f.type));
const groupFields = (defs: ObjectTypeDef) => live(defs).filter((f) => f.columnName && !UNGROUPABLE.includes(f.type));
// The types validateViewDefinition accepts for each setting.
const ofTypes = (defs: ObjectTypeDef, ...types: string[]) => live(defs).filter((f) => types.includes(f.type) && !f.options.inverseOf);
const personFields = (defs: ObjectTypeDef) => ofTypes(defs, "person", "people");
const whenFields = (defs: ObjectTypeDef) => ofTypes(defs, "date", "date_range", "datetime");
const effortFields = (defs: ObjectTypeDef) => ofTypes(defs, "number", "duration");
const rowFields = (defs: ObjectTypeDef) => ofTypes(defs, "person", "people", "link");
const formFields = (defs: ObjectTypeDef) => live(defs).filter((f) => (FORM_FIELD_TYPES as readonly string[]).includes(f.type));

export function viewKey(name: string, taken: readonly string[]): string {
  let base = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 50);
  if (!/^[a-z]/.test(base)) base = `v_${base}`.replace(/_+$/, "");
  let key = base, n = 2;
  while (taken.includes(key)) key = `${base}_${n++}`;
  return key;
}

export function definitionFor(kind: ViewKind, c: Choices, defs: ObjectTypeDef): ViewDefinition {
  const base: ViewDefinition = { filter: null, sort: [], groupBy: null, columns: ["number", "title"] };
  switch (kind) {
    case "kanban": return { ...base, columns: [...base.columns, ...[personFields(defs)[0], ofTypes(defs, "date")[0]].flatMap((f) => (f ? [f.key] : []))], kanban: { statusField: c.status } };
    case "calendar": return { ...base, calendar: { startField: c.start, endField: c.end || null } };
    case "timeline": return { ...base, timeline: { startField: c.start, endField: c.end || null, dependencyField: c.dep || null } };
    case "chart": return { ...base, groupBy: c.group ? { field: c.group } : null,
      chart: { type: c.chart, measure: c.agg === "count" ? { agg: "count" } : { agg: c.agg as "sum", field: c.measure } } };
    case "workload": return { ...base, workload: { personField: c.person, dateField: c.when, effortField: c.effort } };
    case "dispatch": return { ...base, dispatch: { rowField: c.row, startField: c.slot, ...(c.length ? { durationField: c.length } : {}) } };
    case "gallery": return { ...base, columns: ["title", ...live(defs).filter((f) => ["status", "select", "person", "date", "currency"].includes(f.type)).slice(0, 4).map((f) => f.key)],
      gallery: { coverField: c.cover || null, size: c.size, fit: "crop" } };
    case "form": return { ...base, form: { fields: c.fields, heading: `New ${defs.name.toLowerCase()}`, intro: "", titleLabel: "Title", submitLabel: "Submit", thanks: "Thanks, that's been sent." } };
    default: return base;
  }
}

const KINDS: Array<[ViewKind, string]> = [["table", "Table"], ["kanban", "Kanban"], ["calendar", "Calendar"], ["timeline", "Timeline"], ["chart", "Chart"], ["form", "Form"],
  ["workload", "Workload"], ["dispatch", "Dispatch"], ["gallery", "Gallery"]];

const ABOUT: Record<ViewKind, { text: string; colour: string }> = {
  table: { text: "Rows and columns, edited where you see them", colour: "sky" },
  kanban: { text: "Cards in columns by status; drag one to move it", colour: "plum" },
  calendar: { text: "Records on the days they fall", colour: "clay" },
  timeline: { text: "A Gantt of start and end dates, with dependencies", colour: "teal" },
  chart: { text: "Counts and totals as bars, lines or a pie", colour: "indigo" },
  form: { text: "A form that adds a record each time it's sent", colour: "rose" },
  workload: { text: "Each person's hours, week by week", colour: "moss" },
  dispatch: { text: "Who is booked when, in a day or week grid", colour: "sky" },
  gallery: { text: "Cards with a cover image, like a mood board", colour: "plum" },
};

function KindPreview({ kind }: { kind: ViewKind }) {
  const n = (count: number) => Array.from({ length: count }, (_, i) => i);
  return (
    <div className="sx-kp" data-kind={kind} aria-hidden>
      {kind === "table" && n(5).map((i) => <div key={i} className="sx-kp-row"><i /><b data-c={["moss", "sky", "clay", "moss", "rose"][i]} /><i /></div>)}
      {kind === "kanban" && n(3).map((i) => <div key={i} className="sx-kp-col"><b data-c={["clay", "sky", "moss"][i]} />{n(3 - (i % 2)).map((j) => <i key={j} />)}</div>)}
      {kind === "calendar" && <div className="sx-kp-cal">{n(28).map((i) => <i key={i}>{[3, 9, 10, 17, 22].includes(i) && <b data-c={["clay", "sky", "sky", "moss", "rose"][[3, 9, 10, 17, 22].indexOf(i)]} />}</i>)}</div>}
      {kind === "timeline" && n(5).map((i) => <div key={i} className="sx-kp-bar" style={{ marginLeft: `${[4, 18, 30, 12, 46][i]}%`, width: `${[30, 34, 40, 22, 38][i]}%` }}><b data-c={["teal", "teal", "indigo", "teal", "indigo"][i]} /></div>)}
      {kind === "chart" && <div className="sx-kp-chart">{[60, 85, 40, 95, 70, 55].map((h, i) => <b key={i} data-c="indigo" style={{ height: `${h}%` }} />)}</div>}
      {kind === "form" && <div className="sx-kp-form"><b data-c="rose" />{n(3).map((i) => <i key={i} />)}<em data-c="rose" /></div>}
      {kind === "workload" && <div className="sx-kp-heat">{n(24).map((i) => <b key={i} data-c="moss" style={{ opacity: [0.3, 0.6, 1, 0.45, 0.8, 0.2][i % 6] }} />)}</div>}
      {kind === "dispatch" && n(4).map((i) => <div key={i} className="sx-kp-lane"><i /><b data-c="sky" style={{ marginLeft: `${[8, 30, 18, 50][i]}%`, width: `${[26, 20, 34, 22][i]}%` }} /></div>)}
      {kind === "gallery" && <div className="sx-kp-gallery">{n(6).map((i) => <div key={i}><b data-c={["plum", "sky", "clay", "moss", "rose", "teal"][i]} /><i /></div>)}</div>}
    </div>
  );
}

export function NewViewDialog({ defs, views, open, onOpenChange, onCreate }: {
  defs: ObjectTypeDef; views: readonly BoardView[]; open: boolean; onOpenChange: (open: boolean) => void; onCreate: (v: NewView) => Promise<boolean>;
}) {
  const dated = datedFields(defs);
  const required = formFields(defs).filter((f) => f.required).map((f) => f.key);
  const [kind, setKind] = useState<ViewKind>("table");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [c, setC] = useState<Choices>({
    start: dated[0]?.key ?? "", end: "", dep: dependencyFields(defs)[0]?.key ?? "", group: groupFields(defs)[0]?.key ?? "",
    chart: "bar", agg: "count", measure: numberFields(defs)[0]?.key ?? "", fields: required, status: mainStatus(defs)?.key ?? "",
    person: personFields(defs)[0]?.key ?? "", when: whenFields(defs)[0]?.key ?? "", effort: effortFields(defs)[0]?.key ?? "",
    row: rowFields(defs)[0]?.key ?? "",
    slot: (ofTypes(defs, "datetime")[0] ?? whenFields(defs)[0])?.key ?? "", length: ofTypes(defs, "duration")[0]?.key ?? "",
    cover: ofTypes(defs, "file")[0]?.key ?? "", size: "m",
  });
  const set = (p: Partial<Choices>) => setC((x) => ({ ...x, ...p }));
  const startField = dated.find((f) => f.key === c.start);
  const ends = startField && startField.type !== "date_range" ? dated.filter((f) => f.type === startField.type && f.key !== startField.key) : [];

  async function create() {
    const n = name.trim() || (KINDS.find((k) => k[0] === kind)![1]);
    setBusy(true);
    const ok = await onCreate({ key: viewKey(n, views.map((v) => v.key)), name: n, kind, definition: definitionFor(kind, c, defs) });
    setBusy(false);
    if (ok) { setName(""); onOpenChange(false); }
  }
  // The same tests as the settings below.
  const needs: Partial<Record<ViewKind, string>> = {
    ...(live(defs).some((f) => f.type === "status") ? {} : { kanban: "Needs a status column" }),
    ...(dated.length ? {} : { calendar: "Needs a date column", timeline: "Needs a date column" }),
    ...(personFields(defs).length && whenFields(defs).length && effortFields(defs).length ? {} : { workload: "Needs a person, a date and a number column" }),
    ...(rowFields(defs).length && whenFields(defs).length ? {} : { dispatch: "Needs a person and a date column" }),
  };
  const blocked = !!needs[kind];

  const select = (label: string, value: string, options: FieldDef[], onChange: (v: string) => void, none?: string) => (
    <label className="wl-form-q">{label}
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        {none !== undefined && <option value="">{none}</option>}
        {options.map((f) => <option key={f.key} value={f.key}>{f.name}</option>)}
      </Select>
    </label>
  );

  const label = KINDS.find((k) => k[0] === kind)![1];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" closeLabel="Close" dismissible={!busy} className="sx-nv">
        <DialogTitle>Add a view</DialogTitle>
        <DialogDescription>Another way to look at this board: the same records, with the same access.</DialogDescription>
        <form className="sx-nv-body" onSubmit={(e) => { e.preventDefault(); if (!blocked) void create(); }}>
          <fieldset className="sx-nv-kinds"><legend className="fx-sr-only">Kind of view</legend>
            {KINDS.map(([k, l]) => {
              const Icon = ICONS[k];
              return (
                <label key={k} className="sx-nv-kind" data-colour={ABOUT[k].colour} data-blocked={needs[k] ? "" : undefined}>
                  <input type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} />
                  <span className="sx-nv-icon"><Icon size={20} strokeWidth={2} aria-hidden /></span>
                  <span className="sx-nv-words">
                    <span className="sx-nv-name">{l}</span>
                    <span className="sx-nv-text">{needs[k] ?? ABOUT[k].text}</span>
                  </span>
                </label>
              );
            })}
          </fieldset>
          <div className="sx-nv-side" data-colour={ABOUT[kind].colour}>
            <KindPreview kind={kind} />
            <div className="sx-nv-settings">
              <label className="wl-form-q">Name<input className="fx-input" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder={label} /></label>
              {kind === "kanban" && select("Lay out by", c.status, live(defs).filter((f) => f.type === "status"), (v) => set({ status: v }))}
              {(kind === "calendar" || kind === "timeline") && (dated.length === 0
                ? <Alert tone="warning" size="sm">This board has no date field to place records by.</Alert>
                : <>
                  {select(kind === "calendar" ? "Date" : "Start", c.start, dated, (v) => set({ start: v, end: "" }))}
                  {ends.length > 0 && select("End", c.end, ends, (v) => set({ end: v }), "None")}
                  {kind === "timeline" && select("Dependencies", c.dep, dependencyFields(defs), (v) => set({ dep: v }), "None")}
                </>)}
              {kind === "chart" && <>
                <label className="wl-form-q">Chart
                  <Select value={c.chart} onChange={(e) => set({ chart: e.target.value as ChartType })}>
                    <option value="bar">Bar</option><option value="line">Line</option><option value="pie">Pie</option>
                  </Select>
                </label>
                {select("Group by", c.group, groupFields(defs), (v) => set({ group: v }))}
                <label className="wl-form-q">Measure
                  <Select value={c.agg} onChange={(e) => set({ agg: e.target.value })}>
                    <option value="count">Number of records</option>
                    {numberFields(defs).length > 0 && <><option value="sum">Total of…</option><option value="avg">Average of…</option></>}
                  </Select>
                </label>
                {c.agg !== "count" && select("Of", c.measure, numberFields(defs), (v) => set({ measure: v }))}
              </>}
              {kind === "workload" && (personFields(defs).length && whenFields(defs).length && effortFields(defs).length ? <>
                {select("Person", c.person, personFields(defs), (v) => set({ person: v }))}
                {select("When", c.when, whenFields(defs), (v) => set({ when: v }))}
                {select("Effort (hours, or a duration)", c.effort, effortFields(defs), (v) => set({ effort: v }))}
              </> : <Alert tone="warning" size="sm">A workload view needs a person field, a date field and a number or duration field.</Alert>)}
              {kind === "dispatch" && (rowFields(defs).length && whenFields(defs).length ? <>
                {select("Rows", c.row, rowFields(defs), (v) => set({ row: v }))}
                {select("Scheduled", c.slot, whenFields(defs), (v) => set({ slot: v }))}
                {select("Length", c.length, effortFields(defs), (v) => set({ length: v }), "One hour")}
              </> : <Alert tone="warning" size="sm">A dispatch board needs a person or link field and a date field.</Alert>)}
              {kind === "gallery" && <>
                {select("Cover image", c.cover, ofTypes(defs, "file"), (v) => set({ cover: v }), "None")}
                <label className="wl-form-q">Card size
                  <Select value={c.size} onChange={(e) => set({ size: e.target.value as CardSize })}>
                    <option value="s">Small</option><option value="m">Medium</option><option value="l">Large</option>
                  </Select>
                </label>
              </>}
              {kind === "form" && (
                <fieldset className="wl-form-set"><legend>Questions (the title is always asked)</legend>
                  {formFields(defs).map((f) => (
                    <label key={f.key} className="wl-row">
                      <input type="checkbox" checked={c.fields.includes(f.key)} disabled={required.includes(f.key)}
                        onChange={() => set({ fields: c.fields.includes(f.key) ? c.fields.filter((k) => k !== f.key) : [...c.fields, f.key] })} />
                      {f.name}{required.includes(f.key) && " (required)"}
                    </label>
                  ))}
                </fieldset>
              )}
            </div>
            <DialogFooter>
              <button type="submit" className="fx-btn fx-btn-primary" disabled={busy || blocked}>{busy ? "Adding…" : `Add ${label.toLowerCase()} view`}</button>
            </DialogFooter>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
