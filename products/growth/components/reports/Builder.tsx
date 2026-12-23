"use client";

import { useState, useTransition } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { CheckboxGroup, RadioCards, RadioGroup, Switch } from "@/packages/brand/react/Choice";
import { Button, buttonClass, IconButton, Select } from "@/packages/brand/react/controls";
import { DateRangePicker } from "@/packages/brand/react/DateField";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { FormActions, FormSection } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { Picker } from "@/packages/brand/react/Picker";
import { MultiSelect, TagInput } from "@/packages/brand/react/TagInput";
import type { BuilderDraft } from "@/lib/reports/builder";
import { CHARTS, chartFits } from "@/lib/reports/charts";
import type { Answer, FilterOp, ReportFilter } from "@/lib/reports/query";
import type { CatalogueColumn, CatalogueDataset } from "@/lib/reports/view";
import { FILTER_OP_WORDS, valueWords } from "@/lib/reports/words";
import { HEAD } from "@/lib/brand/head";
import { ReportChartView } from "./Chart";
import { ReportTable } from "./ReportTable";
import "./reports.css";

const TIME = ["day", "week", "month"] as const;
const PERIOD_CHOICES = [
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "90d", label: "Last 90 days" },
  { value: "12m", label: "Last 12 months" },
  { value: "this_month", label: "This month" },
  { value: "last_month", label: "Last month" },
  { value: "today", label: "Today" },
  { value: "viewer", label: "Whoever opens it chooses" },
  { value: "custom", label: "Two days of your own" },
] as const;
const CHART_WORDS: Readonly<Record<string, { label: string; description: string }>> = {
  none: { label: "No chart", description: "The table alone" },
  bars: { label: "Bars", description: "Each value of the grouping, ranked, with its share of the total" },
  time: { label: "Over time", description: "By day, week or month across the period" },
  stack: { label: "Stack", description: "Each value of the first grouping cut into the second's" },
};
const MAX_MEASURES = 3;

/** The first operator the column takes. */
const freshFilter = (c: CatalogueColumn): ReportFilter => ({ column: c.id, op: c.ops[0]!, values: [] });
const needs = (op: FilterOp) => (op === "between" ? 2 : op === "empty" || op === "not_empty" ? 0 : op === "is" || op === "is_not" ? -1 : 1);
const datasetLine = (x: { about: string; manageOnly?: boolean }) => (x.manageOnly ? `${x.about} Only people who can see revenue read it.` : x.about);

/** The server reads the draft with the tools' own rules and says any refusal in their words. */
export function Builder({
  catalogue,
  start,
  save,
  preview,
  cancelHref,
  saveLabel,
}: {
  catalogue: readonly CatalogueDataset[];
  start: BuilderDraft;
  save: (prev: ActionState, form: FormData) => Promise<ActionState>;
  preview: (draft: BuilderDraft) => Promise<Answer | { error: string }>;
  cancelHref: string;
  saveLabel: string;
}) {
  const [draft, setDraft] = useState<BuilderDraft>(start);
  const [shown, setShown] = useState<Answer | { error: string } | null>(null);
  const [pending, run] = useTransition();
  const set = (change: Partial<BuilderDraft>) => setDraft((d) => ({ ...d, ...change }));
  const d = catalogue.find((x) => x.id === draft.dataset) ?? catalogue[0]!;
  const col = (id: string) => d.columns.find((c) => c.id === id);
  const dayLabel = col("day")?.label ?? "Day";
  const groupBy = draft.groups.filter(Boolean);
  const grouped = groupBy.length > 0;
  const groupChoices = [...TIME.map((t) => ({ value: t, label: `${dayLabel}, by ${t}` })), ...d.columns.filter((c) => c.group && c.id !== "day").map((c) => ({ value: c.id, label: c.label }))];
  const measureChoices = d.columns.flatMap((c) => c.measures);
  const sortChoices = grouped
    ? [...groupBy.map((g) => ({ value: g, label: groupChoices.find((x) => x.value === g)?.label ?? g })), { value: "count", label: "Count" }, ...measureChoices.filter((m) => draft.measures.includes(m.id)).map((m) => ({ value: m.id, label: m.label }))]
    : draft.columns.map((c) => ({ value: c, label: col(c)?.label ?? c }));
  const charts = CHARTS.filter((c) => chartFits(c, groupBy));

  const chooseDataset = (id: string) => {
    const next = catalogue.find((x) => x.id === id);
    if (!next) return;
    set({ dataset: id, columns: [...next.starts.columns], groups: ["", ""], measures: [], filters: [], sortBy: "", chart: "none" });
    setShown(null);
  };
  const chooseGroups = (groups: [string, string]) => {
    const g = groups.filter(Boolean);
    set({ groups, sortBy: "", chart: chartFits(draft.chart as never, g) ? draft.chart : "none" });
  };
  const moveColumn = (i: number, by: number) =>
    setDraft((x) => {
      const j = i + by;
      if (j < 0 || j >= x.columns.length) return x;
      const columns = [...x.columns];
      [columns[i], columns[j]] = [columns[j]!, columns[i]!];
      return { ...x, columns };
    });
  const setFilter = (i: number, change: Partial<ReportFilter>) => set({ filters: draft.filters.map((f, j) => (j === i ? { ...f, ...change } : f)) });

  return (
    <ActionForm action={save}>
      <input type="hidden" name="draft" value={JSON.stringify(draft)} />
      <div className="growth-report">
        <FormSection stacked title="Dataset">
          {/* On a phone the same choice is one select. One is drawn at a time; both choose through chooseDataset. */}
          <div className="growth-report-datasets-wide">
            <RadioGroup
              orientation="horizontal"
              legend="What the report reads"
              value={d.id}
              onValueChange={chooseDataset}
              options={catalogue.map((x) => ({
                value: x.id,
                label: x.name,
                disabled: !x.mayRead,
              }))}
            />
            <p className="growth-muted growth-report-dataset-line">{datasetLine(d)}</p>
          </div>
          <div className="growth-report-datasets-narrow">
            <Field label="What the report reads" hint={datasetLine(d)}>
              <Select value={d.id} onChange={(e) => chooseDataset(e.currentTarget.value)}>
                {catalogue.map((x) => (
                  <option key={x.id} value={x.id} disabled={!x.mayRead}>
                    {x.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        </FormSection>

        <FormSection stacked title="Group by" description="Up to two, the second within the first. Ungrouped, it lists rows and draws no chart.">
          <div className="growth-report-pair">
            <Field label="First grouping">
              <Select value={draft.groups[0]} onChange={(e) => chooseGroups([e.currentTarget.value, e.currentTarget.value ? draft.groups[1] : ""])}>
                <option value="">None: list the rows</option>
                {groupChoices.map((g) => (
                  <option key={g.value} value={g.value}>
                    {g.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Then by" hint={draft.groups[0] ? undefined : "Choose the first grouping first."}>
              <Select value={draft.groups[1]} disabled={!draft.groups[0]} onChange={(e) => chooseGroups([draft.groups[0], e.currentTarget.value])}>
                <option value="">Nothing more</option>
                {groupChoices
                  .filter((g) => g.value !== draft.groups[0])
                  .map((g) => (
                    <option key={g.value} value={g.value}>
                      {g.label}
                    </option>
                  ))}
              </Select>
            </Field>
          </div>
        </FormSection>

        {grouped ? (
          <FormSection stacked title="Measures" description="Count, and up to three more, for each group.">
            {measureChoices.length === 0 ? (
              <p className="growth-muted">This dataset has no number to add up, so each group shows its count.</p>
            ) : measureChoices.length > 8 ? (
              <Field label="Measures besides the count" hint="Type to find one: a sum, average, lowest or highest.">
                <MultiSelect max={MAX_MEASURES} value={draft.measures} onValueChange={(v) => set({ measures: v.slice(0, MAX_MEASURES) })} options={measureChoices.map((m) => ({ value: m.id, label: m.label }))} />
              </Field>
            ) : (
              <CheckboxGroup
                legend="Measures"
                value={["count", ...draft.measures]}
                onValueChange={(v) => set({ measures: (v as string[]).filter((m) => m !== "count").slice(0, MAX_MEASURES) })}
                options={[{ value: "count", label: "Count", disabled: true }, ...measureChoices.map((m) => ({ value: m.id, label: m.label, disabled: !draft.measures.includes(m.id) && draft.measures.length >= MAX_MEASURES }))]}
              />
            )}
          </FormSection>
        ) : (
          <FormSection stacked title="Columns" description="What each row shows, in order. Sums and averages need a grouping first.">
            <ol className="growth-report-columns" aria-label="Columns shown">
              {draft.columns.map((c, i) => (
                <li key={c}>
                  <span>
                    {col(c)?.label ?? c}
                    {col(c)?.person ? <span className="growth-muted"> (names a person)</span> : null}
                  </span>
                  <span className="growth-actions">
                    <IconButton aria-label={`Move ${col(c)?.label ?? c} up`} disabled={i === 0} onClick={() => moveColumn(i, -1)}>
                      <Icon name="arrow-up" />
                    </IconButton>
                    <IconButton aria-label={`Move ${col(c)?.label ?? c} down`} disabled={i === draft.columns.length - 1} onClick={() => moveColumn(i, 1)}>
                      <Icon name="arrow-down" />
                    </IconButton>
                    <IconButton aria-label={`Remove ${col(c)?.label ?? c}`} onClick={() => set({ columns: draft.columns.filter((x) => x !== c), sortBy: draft.sortBy === c ? "" : draft.sortBy })}>
                      <Icon name="x" />
                    </IconButton>
                  </span>
                </li>
              ))}
            </ol>
            {draft.columns.length < 12 ? (
              <Picker
                aria-label="Add a column"
                placeholder="Add a column"
                value=""
                options={d.columns.filter((c) => !draft.columns.includes(c.id)).map((c) => ({ value: c.id, label: c.label, hint: c.person ? "Names a person" : undefined }))}
                onValueChange={(v) => v && set({ columns: [...draft.columns, v] })}
              />
            ) : null}
          </FormSection>
        )}

        <FormSection stacked title="Filters" description="Any column, shown or not, at most ten.">
          <div className="growth-report-rows">
            {draft.filters.map((f, i) => {
              const c = col(f.column);
              return (
                <div className="growth-report-row" key={i} aria-label={`Filter ${i + 1}`}>
                  <Field label="Column">
                    <Select value={f.column} onChange={(e) => setFilter(i, freshFilter(col(e.currentTarget.value)!))}>
                      {d.columns.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Is">
                    <Select value={f.op} onChange={(e) => setFilter(i, { op: e.currentTarget.value as FilterOp, values: [] })}>
                      {(c?.ops ?? []).map((op) => (
                        <option key={op} value={op}>
                          {FILTER_OP_WORDS[op]}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  {c ? <FilterValues column={c} filter={f} onChange={(values) => setFilter(i, { values })} /> : null}
                  <IconButton aria-label={`Remove filter ${i + 1}`} onClick={() => set({ filters: draft.filters.filter((_, j) => j !== i) })}>
                    <Icon name="x" />
                  </IconButton>
                </div>
              );
            })}
            {draft.filters.length < 10 ? (
              <span>
                <Button type="button" variant="secondary" size="sm" onClick={() => set({ filters: [...draft.filters, freshFilter(d.columns.find((x) => x.id !== "day") ?? d.columns[0]!)] })}>
                  Add a filter
                </Button>
              </span>
            ) : null}
          </div>
        </FormSection>

        <FormSection stacked title="Sort and rows">
          <div className="growth-report-row">
            <Field label="Sort by">
              <Select value={draft.sortBy} onChange={(e) => set({ sortBy: e.currentTarget.value })}>
                <option value="">{grouped ? "The first measure, or the time" : "The dataset's order"}</option>
                {sortChoices.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </Select>
            </Field>
            {/*
             * The dataset's own order has no direction to turn: the switch shows once something is chosen to sort
             * by.
             */}
            {draft.sortBy ? <Segmented label="Direction" size="sm" value={draft.sortDir} onValueChange={(v) => set({ sortDir: v as "asc" | "desc" })} options={[{ value: "desc", label: "Highest first" }, { value: "asc", label: "Lowest first" }]} /> : null}
            <Segmented label="Rows a page" size="sm" value={String(draft.limit)} onValueChange={(v) => set({ limit: Number(v) })} options={["50", "100", "200"].map((v) => ({ value: v, label: v }))} />
          </div>
        </FormSection>

        <FormSection stacked title="Period">
          <div className="growth-report-row">
            <Field label="Period">
              <Select value={draft.period} onChange={(e) => set({ period: e.currentTarget.value })}>
                {PERIOD_CHOICES.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </Field>
            {draft.period === "custom" ? (
              <DateRangePicker label="Two days of your own" size="sm" timeZone="UTC" value={{ from: draft.from || undefined, to: draft.to || undefined }} onValueChange={(r) => set({ from: r.from ?? "", to: r.to ?? "" })} />
            ) : null}
            <Segmented label="Compare with" size="sm" value={draft.compare || "none"} onValueChange={(v) => set({ compare: v })} options={[{ value: "none", label: "Nothing" }, { value: "previous", label: "The period before" }, { value: "year", label: "A year before" }]} />
          </div>
        </FormSection>

        {charts.length > 1 ? (
          <FormSection stacked title="Chart">
            <RadioCards legend="Chart" orientation="horizontal" value={charts.includes(draft.chart as never) ? draft.chart : "none"} onValueChange={(v) => set({ chart: v })} options={charts.map((c) => ({ value: c, ...CHART_WORDS[c]! }))} />
          </FormSection>
        ) : null}

        <FormSection stacked title="Name and who it is for">
          <Field label="Name" required>
            <Input value={draft.name} onValueChange={(v) => set({ name: v })} maxLength={80} required placeholder="New people by source" />
          </Field>
          <Field label="Description">
            <Textarea value={draft.description} onValueChange={(v) => set({ description: v })} maxLength={140} rows={2} />
          </Field>
          <Switch label="Everyone's report" description={`Off, it is yours alone. Anyone saves either kind; only its maker, or a person who can manage ${HEAD.place}, changes it.`} checked={draft.everyone} onCheckedChange={(v) => set({ everyone: v })} />
          <Switch label="Viewers may change its filters" description="Without editing it: what a share or a mail carries stays the saved report." checked={draft.viewersMayFilter} onCheckedChange={(v) => set({ viewersMayFilter: v })} />
        </FormSection>

        {shown ? (
          "error" in shown ? (
            <Alert tone="warning" title="The preview could not be worked out">
              {shown.error}
            </Alert>
          ) : (
            <section aria-label="Preview" className="growth-report">
              <p className="growth-muted">{`The last 30 days. ${shown.rowWords}`}</p>
              <ReportChartView chart={(charts.includes(draft.chart as never) ? draft.chart : "none") as never} answer={shown} groupBy={groupBy} label="Preview" />
              <ReportTable answer={shown} caption="Preview" />
            </section>
          )
        ) : null}

        <FormActions>
          <a className={buttonClass({ variant: "ghost" })} href={cancelHref}>
            Cancel
          </a>
          <Button type="button" variant="secondary" loading={pending} onClick={() => run(async () => setShown(await answerOf(preview(draft))))}>
            {pending ? "Working it out" : "Preview"}
          </Button>
          <Button type="submit" variant="primary">
            {saveLabel}
          </Button>
        </FormActions>
      </div>
    </ActionForm>
  );
}

function FilterValues({ column, filter, onChange }: { column: CatalogueColumn; filter: ReportFilter; onChange: (values: string[]) => void }) {
  const n = needs(filter.op);
  if (n === 0) return null;
  const v = filter.values;
  if (n === -1 && column.values) {
    return (
      <Field label="Values">
        <MultiSelect value={v} onValueChange={onChange} options={column.values.map((x) => ({ value: x, label: valueWords(column.id, x) }))} />
      </Field>
    );
  }
  if (n === -1 && column.type === "text") {
    return (
      <Field label="Values" hint="Each one you add matches.">
        <TagInput value={v} onValueChange={onChange} />
      </Field>
    );
  }
  if (column.type === "bool") {
    return (
      <Field label="Value">
        <Select value={v[0] ?? ""} onChange={(e) => onChange([e.currentTarget.value])}>
          <option value="">Choose</option>
          <option value="true">Yes</option>
          <option value="false">No</option>
        </Select>
      </Field>
    );
  }
  const type = column.type === "day" ? "date" : "text";
  const mode = column.type === "number" || column.type === "money" ? "decimal" : undefined;
  const one = (i: number, label: string) => (
    <Field label={label} key={i}>
      <Input
        type={type}
        inputMode={mode}
        value={v[i] ?? ""}
        onValueChange={(x) => {
          const next = [...v];
          next[i] = x;
          onChange(n === 2 ? [next[0] ?? "", next[1] ?? ""] : n === -1 ? [x] : [x]);
        }}
      />
    </Field>
  );
  return n === 2 ? (
    <>
      {one(0, "From")}
      {one(1, "To")}
    </>
  ) : (
    one(0, "Value")
  );
}
