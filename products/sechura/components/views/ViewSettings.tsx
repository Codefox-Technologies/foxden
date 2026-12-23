"use client";

import { attempt } from "@/lib/ui/attempt";
import { useEffect, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";
import type { FieldDef, ObjectTypeDef } from "@/lib/core/types";
import {
  colourFieldOf, FORM_FIELD_TYPES, SAME_DAY_MILESTONE, timelineGroupOf,
  type BoardView, type CalendarMode, type CardSize, type ChartType, type CoverFit, type TimelineZoomSetting, type ViewDefinition,
} from "@/lib/core/views/types";
import { Dialog, DialogContent, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Select } from "@/components/ui/Select";
import { ICON_SM } from "@/components/ui/icons";
import { useSortable } from "@/components/dnd/sortable";
import { moved } from "@/lib/ui/sortable";
import { subItemFieldsAction, type SubItemType } from "@/app/(work)/view-settings-actions";
import { datedFields, dependencyFields } from "./NewViewDialog";
import { ICONS } from "./ViewBar";

/**
 * Each choice saves the view at once through Save view's own path. The panel shows the saved view, so a
 * proposal leaves it as it was and says so.
 */
export type SettingsOutcome = { status: "applied"; definition: ViewDefinition } | { status: "proposed" } | { status: "refused"; error: string };

type Props = {
  defs: ObjectTypeDef;
  view: BoardView;
  boardKey: string;
  onSave: (definition: ViewDefinition) => Promise<SettingsOutcome>;
  onClose: () => void;
  /** Whether this person's saves apply at once (an owner or admin, or a personal view). */
  instant: boolean;
  /** The table's sub-items can be added under its rows (T3 offers their columns). */
  hasSubItems?: boolean;
};

const live = (defs: ObjectTypeDef) => defs.fields.filter((f) => !f.archivedAt && !f.conversionId);
const ofTypes = (defs: ObjectTypeDef, ...types: string[]) => live(defs).filter((f) => types.includes(f.type) && !f.options.inverseOf);
const NUMBER_TYPES = ["number", "currency", "percent", "duration", "rating"];
const UNGROUPABLE = ["date_range", "signature", "location", "long_text"];
const opts = (fs: readonly FieldDef[]) => fs.map((f) => ({ id: f.key, label: f.name }));

type Note = { tone: "saved" | "proposed" | "error"; text: string } | null;

export function ViewSettings({ defs, view, boardKey, onSave, onClose, instant, hasSubItems = false }: Props) {
  // What the panel shows and builds on: the saved view, and straight after a save, what it saved (the board's
  // refresh can arrive after the next change is made).
  const [d, setD] = useState<ViewDefinition>(view.definition);
  useEffect(() => setD(view.definition), [view.definition]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  async function save(patch: (d: ViewDefinition) => ViewDefinition, what: string) {
    setBusy(true);
    const res = await onSave(patch(structuredClone(d)));
    setBusy(false);
    if (res.status === "refused") setNote({ tone: "error", text: res.error });
    else if (res.status === "applied") { setD(res.definition); setNote({ tone: "saved", text: `${what}: saved.` }); }
    else setNote({ tone: "proposed", text: `${what}: sent for approval. The view stays as it is until it's approved.` });
  }
  const Icon = ICONS[view.kind];
  const field = (label: string, value: string, options: Array<{ id: string; label: string }>, onChange: (v: string) => void, hint?: string) => (
    <Row label={label} hint={hint}>
      <Select label={label} value={value} options={options} disabled={busy} onChange={onChange} />
    </Row>
  );
  const none = (label = "None") => ({ id: "", label });

  const colourOptions = [...opts(ofTypes(defs, "status", "select")), none("No colour")];
  const colourValue = colourFieldOf(defs, d)?.key ?? "";
  const colourRow = (label = "Colour by", hint = "Each record wears the colour of its label.") =>
    field(label, colourValue, colourOptions, (v) => void save((x) => ({ ...x, colourBy: v || null }), label), hint);

  const sections: ReactNode[] = [];
  switch (view.kind) {
    case "kanban": {
      const statuses = ofTypes(defs, "status");
      const status = defs.fields.find((f) => f.key === d.kanban?.statusField);
      sections.push(
        <Section key="layout" title="Columns">
          {field("Columns from", d.kanban?.statusField ?? "", opts(statuses), (v) => void save((x) => ({
            ...x, kanban: { ...x.kanban!, statusField: v, hidden: undefined },
            // Swimlanes by the new column field would be one card per lane.
            groupBy: x.groupBy && "field" in x.groupBy && x.groupBy.field === v ? null : x.groupBy,
          }), "Columns from"), "Each label of this status is a column.")}
          {status && <StageList defs={defs} field={status} hidden={d.kanban?.hidden ?? []} busy={busy}
            onChange={(hidden) => void save((x) => ({ ...x, kanban: { ...x.kanban!, hidden } }), "Columns shown")} />}
        </Section>,
        <Section key="cards" title="Cards">
          <CoverRows defs={defs} cover={d.kanban?.coverField ?? null} fit={d.kanban?.fit ?? "crop"} busy={busy}
            onChange={(coverField, fit) => void save((x) => ({ ...x, kanban: { statusField: x.kanban!.statusField, ...(x.kanban!.hidden ? { hidden: x.kanban!.hidden } : {}), ...(coverField ? { coverField, fit } : {}) } }), "Card cover")} />
        </Section>,
      );
      break;
    }
    case "calendar": case "timeline": {
      const cfg = (view.kind === "calendar" ? d.calendar : d.timeline)!;
      const dated = datedFields(defs);
      const start = dated.find((f) => f.key === cfg.startField);
      const ends = start && start.type !== "date_range" ? dated.filter((f) => f.type === start.type && f.key !== start.key) : [];
      const setDated = (p: { startField?: string; endField?: string | null; dependencyField?: string | null; milestone?: string; groupBy?: string | null; zoom?: TimelineZoomSetting; mode?: CalendarMode }, what: string) =>
        void save((x) => (view.kind === "calendar" ? { ...x, calendar: { ...x.calendar!, ...p } } : { ...x, timeline: { ...x.timeline!, ...p } }) as ViewDefinition, what);
      sections.push(
        <Section key="dates" title="Dates">
          {field(view.kind === "calendar" ? "Date" : "Start", cfg.startField, opts(dated), (v) => setDated({ startField: v, endField: null }, view.kind === "calendar" ? "Date" : "Start"))}
          {ends.length > 0 && field("End", cfg.endField ?? "", [none(), ...opts(ends)], (v) => setDated({ endField: v || null }, "End"))}
          {view.kind === "timeline" && field("Dependencies", d.timeline?.dependencyField ?? "", [none(), ...opts(dependencyFields(defs))],
            (v) => setDated({ dependencyField: v || null }, "Dependencies"), "Arrows from a link to records of this board.")}
        </Section>,
      );
      if (view.kind === "timeline") {
        const groups = ofTypes(defs, "status", "select", "person", "team", "checkbox");
        sections.push(
          <Section key="look" title="Layout">
            {field("Group by", timelineGroupOf(defs, d)?.key ?? "", [...opts(groups), none("No groups")], (v) => setDated({ groupBy: v || null }, "Group by"))}
            {field("Milestones", d.timeline?.milestone ?? SAME_DAY_MILESTONE, [{ id: SAME_DAY_MILESTONE, label: "Start and end match" }, ...opts(ofTypes(defs, "checkbox"))],
              (v) => setDated({ milestone: v }, "Milestones"), "Draw a diamond for a matching date or a ticked record.")}
            {colourRow("Colour bars by")}
            <Row label="Opens on" stack>
              <Segmented size="sm" label="Opens on" value={d.timeline?.zoom ?? ""}
                options={[{ value: "", label: "Best fit" }, { value: "day", label: "Days" }, { value: "week", label: "Weeks" }, { value: "month", label: "Months" }]}
                onValueChange={(z) => void save((x) => ({ ...x, timeline: { ...x.timeline!, zoom: (z || undefined) as TimelineZoomSetting | undefined } }), "Opens on")} />
            </Row>
          </Section>,
        );
      } else {
        sections.push(
          <Section key="look" title="Layout">
            {colourRow("Colour events by")}
            <Row label="Opens on" stack>
              <Segmented size="sm" label="Opens on" value={d.calendar?.mode ?? "month"}
                options={[{ value: "month", label: "Month" }, { value: "week", label: "Week" }, { value: "list", label: "List" }]}
                onValueChange={(m) => setDated({ mode: m as CalendarMode }, "Opens on")} />
            </Row>
          </Section>,
        );
      }
      break;
    }
    case "chart": {
      const chart = d.chart!;
      const numbers = live(defs).filter((f) => f.columnName && NUMBER_TYPES.includes(f.type));
      const groups = live(defs).filter((f) => f.columnName && !UNGROUPABLE.includes(f.type));
      const groupKey = d.groupBy && "field" in d.groupBy ? d.groupBy.field : "";
      const setMeasure = (agg: string, fieldKey?: string) => void save((x) => ({
        ...x, chart: { ...x.chart!, measure: agg === "count" ? { agg: "count" } : { agg: agg as "sum", field: fieldKey ?? numbers[0]?.key ?? "" } },
      }), "Measure");
      sections.push(
        <Section key="chart" title="Chart">
          <Row label="Chart" stack>
            <Segmented size="sm" label="Chart" value={chart.type} options={[{ value: "bar", label: "Bars" }, { value: "line", label: "Line" }, { value: "pie", label: "Pie" }]}
              onValueChange={(t) => void save((x) => ({ ...x, chart: { ...x.chart!, type: t as ChartType } }), "Chart")} />
          </Row>
          {field("Group by", groupKey, opts(groups), (v) => void save((x) => ({ ...x, groupBy: { field: v } }), "Group by"))}
          {field("Measure", chart.measure.agg, [{ id: "count", label: "Number of records" },
            ...(numbers.length ? [{ id: "sum", label: "Total" }, { id: "avg", label: "Average" }, { id: "min", label: "Lowest" }, { id: "max", label: "Highest" }] : [])],
            (v) => setMeasure(v, chart.measure.agg !== "count" ? chart.measure.field : undefined))}
          {chart.measure.agg !== "count" && field("Of", chart.measure.field, opts(numbers), (v) => setMeasure(chart.measure.agg, v))}
        </Section>,
      );
      break;
    }
    case "workload": {
      const w = d.workload!;
      const set = (p: Partial<typeof w>, what: string) => void save((x) => ({ ...x, workload: { ...x.workload!, ...p } }), what);
      sections.push(
        <Section key="workload" title="Workload">
          {field("Person", w.personField, opts(ofTypes(defs, "person", "people")), (v) => set({ personField: v }, "Person"), "Whose hours these are.")}
          {field("When", w.dateField, opts(ofTypes(defs, "date", "date_range", "datetime")), (v) => set({ dateField: v }, "When"))}
          {field("Effort", w.effortField, opts(ofTypes(defs, "number", "duration")), (v) => set({ effortField: v }, "Effort"), "Hours (a number) or a duration.")}
        </Section>,
      );
      break;
    }
    case "dispatch": {
      const x0 = d.dispatch!;
      const set = (p: { rowField?: string; startField?: string; durationField?: string | null }, what: string) => void save((x) => {
        const { durationField: _drop, ...rest } = x.dispatch!;
        const durationField = p.durationField === undefined ? x.dispatch!.durationField : p.durationField ?? undefined;
        return { ...x, dispatch: { ...rest, ...(p.rowField ? { rowField: p.rowField } : {}), ...(p.startField ? { startField: p.startField } : {}), ...(durationField ? { durationField } : {}) } };
      }, what);
      sections.push(
        <Section key="dispatch" title="Dispatch">
          {field("Rows", x0.rowField, opts(ofTypes(defs, "person", "people", "link")), (v) => set({ rowField: v }, "Rows"), "A person, or a link to resources.")}
          {field("Scheduled", x0.startField, opts(ofTypes(defs, "datetime", "date", "date_range")), (v) => set({ startField: v }, "Scheduled"))}
          {field("Length", x0.durationField ?? "", [none("One hour"), ...opts(ofTypes(defs, "duration", "number"))], (v) => set({ durationField: v || null }, "Length"))}
          {colourRow("Colour jobs by")}
        </Section>,
      );
      break;
    }
    case "gallery": {
      const g = d.gallery ?? { coverField: null, size: "m" as CardSize, fit: "crop" as CoverFit };
      // By default the card's first status.
      const pill = d.colourBy === undefined ? "" : d.colourBy ?? "~none";
      sections.push(
        <Section key="cards" title="Cards">
          <CoverRows defs={defs} cover={g.coverField} fit={g.fit} busy={busy}
            onChange={(coverField, fit) => void save((x) => ({ ...x, gallery: { ...g, coverField, fit } }), "Card cover")} />
          <Row label="Card size" stack>
            <Segmented size="sm" label="Card size" value={g.size} options={[{ value: "s", label: "Small" }, { value: "m", label: "Medium" }, { value: "l", label: "Large" }]}
              onValueChange={(v) => void save((x) => ({ ...x, gallery: { ...g, size: v as CardSize } }), "Card size")} />
          </Row>
          {field("Label on the card", pill, [{ id: "", label: "First status on the card" }, ...opts(ofTypes(defs, "status", "select")), { id: "~none", label: "None" }],
            (v) => void save((x) => ({ ...x, colourBy: v === "" ? undefined : v === "~none" ? null : v }), "Label on the card"), "Shown as a coloured block on each card.")}
        </Section>,
      );
      break;
    }
    case "table": {
      sections.push(<p key="none" className="sx-vs-note">A table's columns, groups, sorting and footers change where you see them: from a column's header and the toolbar.</p>);
      if (hasSubItems) sections.push(<SubColumns key="sub" boardKey={boardKey} value={d.subColumns} busy={busy}
        onChange={(subColumns) => void save((x) => { const { subColumns: _s, ...rest } = x; return subColumns ? { ...rest, subColumns } : rest; }, "Sub-item columns")} />);
      break;
    }
    case "form": {
      const f = d.form!;
      const askable = live(defs).filter((x) => (FORM_FIELD_TYPES as readonly string[]).includes(x.type));
      sections.push(<p key="form" className="sx-vs-note">
        This form asks {f.fields.length + 1} question{f.fields.length ? "s" : ""} of the {askable.length + 1} it could. Press Edit form on the form to change its questions, their wording, the button and the thank-you message.
      </p>);
      break;
    }
  }

  return (
    <Dialog open onClose={onClose}>
      <DialogContent variant="drawer" side="right" size="md" className="sx-vs" aria-label="View settings">
        <DrawerHeader title="View settings" subtitle={<span className="sx-vs-view"><Icon {...ICON_SM} aria-hidden />{view.name}{view.personal ? " (only you)" : ""}</span>} />
        <div className="sx-vs-body" aria-busy={busy}>
          {sections}
          <p className="sx-vs-who">{view.personal ? "Your own view: changes save for you alone." : instant ? "Changes apply for everyone on this board." : "Changes are sent to the board's owner for approval."}</p>
          <p className={`sx-vs-status${note ? ` sx-vs-${note.tone}` : ""}`} role="status" aria-live="polite">{busy ? "Saving…" : note?.text ?? ""}</p>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="sx-vs-section" aria-label={title}><h3 className="sx-vs-title">{title}</h3>{children}</section>;
}
function Row({ label, hint, children, stack = false }: { label: string; hint?: string; children: ReactNode; stack?: boolean }) {
  return (
    <div className="sx-vs-row" data-stack={stack || undefined}>
      <span className="sx-vs-label" aria-hidden>{label}</span>
      <div className="sx-vs-control">{children}{hint && <span className="sx-vs-hint">{hint}</span>}</div>
    </div>
  );
}

function CoverRows({ defs, cover, fit, busy, onChange }: { defs: ObjectTypeDef; cover: string | null; fit: CoverFit; busy: boolean; onChange: (cover: string | null, fit: CoverFit) => void }) {
  const files = ofTypes(defs, "file");
  if (!files.length) return <p className="sx-vs-note">Add a files column to show a cover image on each card.</p>;
  return (
    <>
      <Row label="Cover image">
        <Select label="Cover image" value={cover ?? ""} disabled={busy} options={[{ id: "", label: "None" }, ...opts(files)]} onChange={(v) => onChange(v || null, fit)} />
      </Row>
      {cover && (
        <Row label="Fit" stack>
          <Segmented size="sm" label="Fit" value={fit} options={[{ value: "crop", label: "Crop to fill" }, { value: "fit", label: "Show whole" }]} onValueChange={(v) => onChange(cover, v as CoverFit)} />
        </Row>
      )}
    </>
  );
}

/** At least one stays shown. */
function StageList({ defs, field, hidden, busy, onChange }: { defs: ObjectTypeDef; field: FieldDef; hidden: readonly string[]; busy: boolean; onChange: (hidden: string[]) => void }) {
  const stages = (defs.stages.get(field.id) ?? []).filter((s) => !s.archivedAt);
  const [ticked, setTicked] = useState<readonly string[]>(hidden);
  useEffect(() => setTicked(hidden), [hidden]);
  const toggle = (key: string) => {
    const next = ticked.includes(key) ? ticked.filter((k) => k !== key) : [...ticked, key];
    if (stages.every((s) => next.includes(s.key))) return;
    setTicked(next);
    onChange(next);
  };
  return (
    <fieldset className="wl-form-set sx-vs-stages" disabled={busy}>
      <legend className="sx-vs-label">Columns shown</legend>
      {stages.map((s) => {
        const on = !ticked.includes(s.key);
        const last = on && stages.filter((x) => !ticked.includes(x.key)).length === 1;
        return (
          <label key={s.key} className="sx-switch-row sx-vs-stage">
            <span className="sx-vs-stage-name"><span className="sx-vs-swatch" data-colour={s.colour} aria-hidden />{s.label}</span>
            <button type="button" role="switch" className="sx-switch" aria-checked={on} aria-label={`Show ${s.label}`} disabled={last}
              title={last ? "A kanban shows at least one column" : undefined} onClick={() => toggle(s.key)} />
          </label>
        );
      })}
    </fieldset>
  );
}

/** "Same as the board": the columns the sub-items share with it. */
function SubColumns({ boardKey, value, busy, onChange }: { boardKey: string; value: readonly string[] | undefined; busy: boolean; onChange: (keys: string[] | undefined) => void }) {
  const [types, setTypes] = useState<SubItemType[] | null>(null);
  useEffect(() => { void attempt(subItemFieldsAction({ board: boardKey })).then((r) => setTypes(r.ok && r.data ? r.data : [])); }, [boardKey]);
  const own = value !== undefined;
  const fields = (() => {
    const m = new Map<string, { key: string; name: string }>();
    for (const t of types ?? []) for (const f of t.fields) if (!m.has(f.key)) m.set(f.key, f);
    return [...m.values()];
  })();
  const shown = (value ?? []).filter((k) => fields.some((f) => f.key === k));
  const rest = fields.filter((f) => !shown.includes(f.key));
  const name = (k: string) => fields.find((f) => f.key === k)?.name ?? k;
  const sort = useSortable({ kind: "sx-vs-sub", ids: shown, axis: "vertical", enabled: own && !busy, onMove: (k, to) => onChange(moved(shown, k, to)) });
  return (
    <section className="sx-vs-section" aria-label="Sub-item columns">
      <h3 className="sx-vs-title">Sub-item columns</h3>
      <p className="sx-vs-note">{types?.length ? `What each sub-item row shows under its ${types.map((t) => t.name.toLowerCase()).join(" or ")}, in the board's columns after the title.` : types ? "This board's records can't have sub-items." : "Loading…"}</p>
      {!!types?.length && <Segmented size="sm" label="Sub-item columns" value={own ? "own" : "same"}
        options={[{ value: "same", label: "Same as the board" }, { value: "own", label: "Choose" }]}
        onValueChange={(v) => onChange(v === "own" ? fields.slice(0, 4).map((f) => f.key) : undefined)} />}
      {own && !!types?.length && (
        <>
          <ol ref={sort.listRef} className="sx-vs-sub" aria-label="Shown, in order">
            {shown.map((k, i) => (
              <li key={k} className="sx-vs-sub-row" {...sort.item(k)}>
                <span ref={sort.handle(k)} className="sx-cols-grip" aria-hidden><GripVertical {...ICON_SM} /></span>
                <span className="sx-vs-sub-name">{name(k)}</span>
                <button type="button" className="sx-icon-btn sx-icon-btn-xs" aria-label={`Move ${name(k)} up`} disabled={busy || i === 0} onClick={() => onChange(moved(shown, k, i - 1))}><ArrowUp aria-hidden /></button>
                <button type="button" className="sx-icon-btn sx-icon-btn-xs" aria-label={`Move ${name(k)} down`} disabled={busy || i === shown.length - 1} onClick={() => onChange(moved(shown, k, i + 1))}><ArrowDown aria-hidden /></button>
                <button type="button" role="switch" className="sx-switch" aria-checked aria-label={`Show ${name(k)}`} disabled={busy} onClick={() => onChange(shown.filter((x) => x !== k))} />
              </li>
            ))}
          </ol>
          {rest.length > 0 && (
            <ul className="sx-vs-sub" aria-label="Not shown">
              {rest.map((f) => (
                <li key={f.key} className="sx-vs-sub-row" data-off="">
                  <span className="sx-cols-grip" aria-hidden />
                  <span className="sx-vs-sub-name">{f.name}</span>
                  <button type="button" role="switch" className="sx-switch" aria-checked={false} aria-label={`Show ${f.name}`} disabled={busy} onClick={() => onChange([...shown, f.key])} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
