"use client";

import { Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { LayoutGrid, Loader2, Plus, X } from "lucide-react";
import { requestOrder } from "@/lib/request-order";
import { Dialog } from "@brand/react/Dialog";
import { FormSection, ModalContent, ModalFooter } from "@/components/modal";
import { buttonClass, IconButton } from "@brand/react/controls";
import { Field, Input, Select } from "@/components/ui";
import { BUCKETS, DATE_PRESETS } from "@/modules/reporting/report-query";
import { DASHBOARD_RANGES, SIZE_WIDTH, SIZES, sizeOf, VIZ, type Size, type Viz, type Width } from "@/modules/dashboards/spec";
import { isSalesBuiltin, salesNumbers, salesStart, startSteps } from "@/modules/dashboards/sales-cycle";
import type { RatePreset } from "@/modules/dashboards/rates";
import { previewWidgetAction } from "./actions";
import { skeletonFor } from "./widget-skeleton";
import { ChartTips } from "./viz";
import { galleryOptions } from "./gallery-options";

/** What the builder offers, from the server: the record types and fields reports can use, and the gallery. */
export interface BuilderCatalog {
  objects: Array<{
    key: string;
    label: string;
    fields: Array<{
      key: string;
      label: string;
      group?: boolean;
      measure?: boolean;
      /** How many different values it holds can be counted. */
      distinct?: boolean;
      date?: boolean;
      /** A yes/no or fixed-list field's values: what a custom rate's condition can match. */
      options?: Array<{ value: string; label: string }>;
    }>;
  }>;
  /** The pipelines, for a card that reads one (a card's Configure panel). */
  pipelines?: Array<{ slug: string; name: string }>;
  /** The rates the builder names (Bastian); a custom rate is built from a field's options. */
  rates?: readonly RatePreset[];
  presets: Array<{ key: string; title: string; description: string; w: number; config: Record<string, unknown> }>;
  /** A Sales cycle builtin also says its group, its kind, how it can be drawn and its numbers. */
  builtins: Array<{
    id: string;
    title: string;
    description: string;
    w: number;
    group?: string;
    kind?: string;
    viz?: readonly string[];
    numbers?: readonly string[];
    /** The words of the pipelines' own milestone steps among `numbers`, which are data. */
    labels?: Readonly<Record<string, string>>;
  }>;
}

export type Draft = Record<string, unknown> & { title: string; w: number };

/**
 * "Add a widget": a gallery of ready-made ones (the Sales cycle numbers, then
 * today's panels and the templates' reports), or one built from a record type,
 * a measure, a grouping and a chart. Whatever is chosen is drawn live beside the choices, run by the
 * server exactly as the grid will run it, before it is added.
 */
export function WidgetBuilder({
  dashboardId,
  catalog,
  filters,
  full,
  onAdd,
  shown,
  onShownChange,
  title,
  cards,
}: {
  /** Null on the Overview, whose widgets are counted under `filters` alone. */
  dashboardId: string | null;
  catalog: BuilderCatalog;
  filters: Record<string, unknown>;
  full: boolean;
  /** With the preview's body, which a page can show until it draws the card itself. */
  onAdd: (draft: Draft, body?: ReactNode) => void;
  /** Opened from somewhere else (the Overview's Change and Add a card menus, Corwin): no button of its own. */
  shown?: boolean;
  onShownChange?: (open: boolean) => void;
  title?: string;
  /** The page's own cards, offered first (the Overview's). */
  cards?: PageCard[];
}) {
  const t = useTranslations("dashboards");
  const [ownOpen, setOwnOpen] = useState(false);
  const open = shown ?? ownOpen;
  const setOpen = onShownChange ?? setOwnOpen;
  const [tab, setTab] = useState<"gallery" | "build">("gallery");
  const [picked, setPicked] = useState<Draft | null>(null);
  const [built, setBuilt] = useState<Draft | null>(null);
  const draft = tab === "gallery" ? picked : built;
  // The preview on screen and the choice it was drawn for.
  const [preview, setPreview] = useState<{ key: string; body?: ReactNode; error?: string } | null>(null);
  // Each choice is drawn once: picking it again shows it at once (Corwin: the gallery "loads previews lazily, one at a time, and caches them").
  const drawn = useRef(new Map<string, { body?: ReactNode; error?: string }>());
  const [order] = useState(requestOrder);
  const want = draft ? JSON.stringify([draft, filters]) : null;
  // A choice whose preview has not landed yet: the last one stays, dimmed, under a spinner.
  const loading = !!draft && !isPageCardDraft(draft) && preview?.key !== want;

  // Every change of choice redraws the preview, a moment after the last one,
  // and only the last answer is shown (Corwin: changing the selects made
  // the dialog grow, vanish and come back).
  useEffect(() => {
    const id = order.begin();
    if (!open || !draft || !want) return setPreview(null);
    // A page card is drawn by the page itself, from its own numbers.
    if (isPageCardDraft(draft)) return setPreview({ key: want, body: <p className="text-sm text-muted-foreground">This card is drawn on the page with its own numbers once it is added.</p> });
    const known = drawn.current.get(want);
    if (known) return setPreview({ key: want, ...known });
    const timer = setTimeout(() => {
      // Neither the request nor its answer is a transition: after a
      // quick second change the newest answer, set as a transition, was never
      // drawn, the preview stuck on "Counting…" though the server had answered;
      // a transition started as a server action settles can wait on the
      // router's own for that action. Set plainly, a body still loading its code
      // waits in the preview's own Suspense boundary below, never above the
      // dialog. A request that fails says so instead of waiting for ever, and is
      // not kept, so the same choice asks again.
      previewWidgetAction(dashboardId, { id: "wdg_0", ...draft }, filters)
        .then(
          (result) => {
            drawn.current.set(want, result);
            return result;
          },
          () => ({ error: "The preview could not be drawn. Change a choice to try again." }),
        )
        .then((result) => {
          if (order.isLatest(id)) setPreview({ key: want, ...result });
        });
    }, 150);
    return () => clearTimeout(timer);
    // `want` stands for the draft and the filters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, want, dashboardId]);

  return (
    <>
      {shown === undefined ? (
        <button type="button" className={buttonClass({ variant: "primary" })} disabled={full} onClick={() => setOpen(true)}>
          <Plus className="size-4" aria-hidden />
          {full ? t("full") : t("addWidget")}
        </button>
      ) : null}
      <Dialog open={open} onClose={() => setOpen(false)}>
        <ModalContent size="xl" title={title ?? t("addWidget")} description={t("addWidgetHint")} closeLabel={t("close")} icon={<LayoutGrid />} record={null}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!draft || (!loading && preview?.error)) return;
              // The last preview stands for another choice while this one loads: the page draws the card itself then.
              onAdd(draft, isPageCardDraft(draft) || loading ? undefined : preview?.body);
              setOpen(false);
            }}
          >
            {/* One size side by side whatever is chosen (Corwin): fields that appear, a Sales
                cycle number's options or a taller preview scroll inside, so the dialog never jumps. */}
            <div className="grid grid-cols-1 gap-6 lg:h-[36rem] lg:grid-cols-2">
              <div className="min-w-0 space-y-4 lg:-ml-1 lg:overflow-y-auto lg:pr-2 lg:pb-1 lg:pl-1">
                <div role="group" aria-label={t("addWidget")} className="inline-flex gap-1 rounded-xl bg-secondary p-1">
                  {(["gallery", "build"] as const).map((value) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={tab === value}
                      onClick={() => setTab(value)}
                      className="fx-press rounded-lg px-3 py-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm"
                    >
                      {value === "gallery" ? t("readyMade") : t("buildYourOwn")}
                    </button>
                  ))}
                </div>
                {tab === "gallery" ? (
                  <Gallery catalog={catalog} cards={cards} picked={picked} onPick={setPicked} />
                ) : (
                  <Build catalog={catalog} onChange={setBuilt} />
                )}
              </div>
              <FormSection title={t("preview")} className="min-w-0">
                {/* Drawn by the server exactly as the grid will draw it, the hover included.
                    One height whatever it holds, so the dialog keeps its size and the form never moves. */}
                <ChartTips>
                  <div
                    data-builder-preview=""
                    aria-live="polite"
                    aria-busy={loading}
                    className="relative h-80 overflow-auto rounded-xl border border-dashed border-border bg-[var(--fx-surface)] p-3"
                  >
                    {!draft ? (
                      <p className="text-sm text-muted-foreground">{t("previewEmpty")}</p>
                    ) : !preview ? (
                      <PreviewSkeleton label={t("previewLoading")} draft={draft} />
                    ) : (
                      <div className={loading ? "opacity-50 transition-opacity" : "transition-opacity"}>
                        {preview.error ? (
                          <p role="alert" className="text-sm text-danger-700 [overflow-wrap:anywhere]">
                            {preview.error}
                          </p>
                        ) : (
                          // A body whose code is still loading waits here, never above the dialog.
                          <Suspense fallback={<PreviewSkeleton label={t("previewLoading")} draft={draft} />}>{preview.body}</Suspense>
                        )}
                      </div>
                    )}
                    {loading && preview ? (
                      <span role="status" className="absolute top-2 right-2 inline-flex items-center gap-1.5 rounded-full bg-card px-2 py-1 text-xs text-muted-foreground shadow-sm">
                        <Loader2 aria-hidden className="size-3.5 animate-spin" />
                        {t("previewLoading")}
                      </span>
                    ) : null}
                  </div>
                </ChartTips>
              </FormSection>
            </div>
            <ModalFooter label={title ?? t("addToDashboard")} disabled={!draft || (!loading && Boolean(preview?.error))} />
          </form>
        </ModalContent>
      </Dialog>
    </>
  );
}

/** A card's shape while its first preview is drawn: the card the grid's skeleton draws for its kind (Corwin). */
function PreviewSkeleton({ label, draft }: { label: string; draft: Draft | null }) {
  return (
    <div role="status" aria-busy="true">
      <span className="fx-sr-only">{label}</span>
      {skeletonFor({ kind: String(draft?.kind ?? "report"), config: draft?.config })}
    </div>
  );
}

import type { PageCard } from "./gallery-options";
export type { PageCard };

/** What a picked page card hands back: no widget, the page draws it itself. */
export const isPageCardDraft = (draft: Record<string, unknown> | null): draft is Draft & { kind: "card"; config: { card: string } } => draft?.kind === "card";


/**
 * The ready-made cards, by category with a search (Corwin: Add a card
 * opens "a gallery with search and categories"): the page's own cards when it
 * has some, the Sales cycle numbers, today's panels, then the templates'
 * reports by the shape they draw.
 */
function Gallery({ catalog, cards = [], picked, onPick }: { catalog: BuilderCatalog; cards?: PageCard[]; picked: Draft | null; onPick: (d: Draft) => void }) {
  const t = useTranslations("dashboards");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const options = galleryOptions(catalog, cards, t("salesCycle.group"));
  const groups = [...new Set(options.map((o) => o.group))];
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = options.filter(
    (o) => (!category || o.group === category) && words.every((word) => `${o.title} ${o.description}`.toLowerCase().includes(word)),
  );
  const pickedBuiltin = picked?.kind === "builtin" ? (picked.config as { builtin?: string }).builtin : undefined;
  // A Sales cycle number stays picked while its options change its title and config.
  const isPicked = (option: (typeof options)[number]) =>
    option.draft.kind === "builtin"
      ? pickedBuiltin === (option.draft.config as { builtin: string }).builtin
      : picked?.title === option.draft.title && JSON.stringify(picked.config) === JSON.stringify(option.draft.config);
  const radio = (option: (typeof options)[number]) => (
    <label
      key={option.key}
      className="flex cursor-pointer gap-3 rounded-xl border border-border p-3 hover:bg-[var(--fx-hover,var(--fx-accent-soft))] has-[:checked]:border-[var(--fx-accent)] has-[:checked]:bg-[var(--fx-accent-soft)]"
    >
      <input type="radio" name="gallery" className="mt-1" checked={isPicked(option)} onChange={() => onPick(option.draft)} />
      <span className="min-w-0">
        <span className="block text-sm font-medium">{option.title}</span>
        <span className="block text-xs text-muted-foreground">{option.description}</span>
      </span>
    </label>
  );
  const salesPicked = catalog.builtins.find((b) => b.group && b.id === pickedBuiltin);
  const chip = (value: string | null, label: string) => (
    <button
      key={label}
      type="button"
      aria-pressed={category === value}
      onClick={() => setCategory(value)}
      className="fx-press rounded-full border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground aria-pressed:border-[var(--fx-accent)] aria-pressed:bg-[var(--fx-accent-soft)] aria-pressed:text-foreground"
    >
      {label}
    </button>
  );
  return (
    <div className="space-y-3">
      <Input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search cards" aria-label="Search cards" data-autofocus="" />
      <div role="group" aria-label="Categories" className="flex flex-wrap gap-1.5">
        {chip(null, "All")}
        {groups.map((group) => chip(group, group))}
      </div>
      <fieldset className="max-h-96 space-y-1 overflow-y-auto">
        <legend className="sr-only">{t("readyMade")}</legend>
        {matches.length === 0 ? <p className="px-1 py-2 text-sm text-muted-foreground">No card matches. Build your own makes any count you need.</p> : null}
        {groups.map((group) => {
          const rows = matches.filter((o) => o.group === group);
          return rows.length > 0 ? (
            <div key={group} role="group" aria-label={group} className="space-y-1 pb-3">
              <p className="px-1 text-xs font-semibold text-foreground">{group}</p>
              {rows.map(radio)}
            </div>
          ) : null;
        })}
      </fieldset>
      {salesPicked && picked ? <SalesOptions entry={salesPicked} draft={picked} onChange={onPick} /> : null}
    </div>
  );
}

/**
 * A Sales cycle number's choices: how it is drawn, which number a single
 * number or a line shows (the widget is named after it), the period, the
 * dashboard's unless it keeps one of its own, and for a Funnel number the step
 * its group starts at. A Now number has no period.
 */
export function SalesOptions({
  entry,
  draft,
  onChange,
}: {
  entry: BuilderCatalog["builtins"][number];
  draft: Draft;
  onChange: (d: Draft) => void;
}) {
  const t = useTranslations("dashboards");
  const params = (draft.config as { params?: Record<string, string> }).params ?? {};
  const vizList = entry.viz ?? [];
  const steps = isSalesBuiltin(entry.id) ? startSteps(entry.id) : [];
  const defaultStart = isSalesBuiltin(entry.id) ? salesStart(entry.id) : undefined;
  // A funnel's steps begin where its group does, so a number before that is not offered.
  const numbersFrom = (start: string | undefined) => (isSalesBuiltin(entry.id) ? salesNumbers(entry.id, start, entry.numbers) : (entry.numbers ?? []));
  const numberWord = (n: string) => entry.labels?.[n] ?? t(`salesCycle.numbers.${n}`);
  const numbers = numbersFrom(params.startStep);
  const viz = params.viz ?? vizList[0];
  const single = viz === "number" || viz === "line";
  const set = (next: Record<string, string | undefined>) => {
    const merged: Record<string, string | undefined> = { ...params, ...next };
    if (merged.startStep === defaultStart) delete merged.startStep;
    const one = merged.viz === "number" || merged.viz === "line";
    if (!one || (merged.number && !numbersFrom(merged.startStep).includes(merged.number))) delete merged.number;
    const kept = Object.fromEntries(Object.entries(merged).filter(([, value]) => value));
    onChange({
      kind: "builtin",
      title: one ? numberWord(merged.number ?? numbersFrom(merged.startStep)[0]!) : entry.title,
      w: merged.viz === "number" ? 3 : entry.w,
      config: { builtin: entry.id, ...(Object.keys(kept).length > 0 ? { params: kept } : {}) },
    });
  };
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {vizList.length > 1 ? (
        <Field label={t("build.viz")}>
          <Select value={viz} onChange={(event) => set({ viz: event.target.value })}>
            {vizList.map((v) => (
              <option key={v} value={v}>
                {t(`viz.${v}`)}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      {single && numbers.length > 1 ? (
        <Field label={t("salesCycle.number")}>
          <Select value={params.number ?? numbers[0]} onChange={(event) => set({ number: event.target.value })}>
            {numbers.map((n) => (
              <option key={n} value={n}>
                {numberWord(n)}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      {entry.kind !== "now" ? (
        <Field label={t("build.period")}>
          <Select value={params.range ?? ""} onChange={(event) => set({ range: event.target.value || undefined })}>
            <option value="">{t("build.dashboardPeriod")}</option>
            {DASHBOARD_RANGES.filter((r) => r !== "custom").map((r) => (
              <option key={r} value={r}>
                {t(`ranges.${r}`)}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      {steps.length > 1 ? (
        <Field label={t("salesCycle.startStep")}>
          <Select value={params.startStep ?? defaultStart} onChange={(event) => set({ startStep: event.target.value })}>
            {steps.map((step) => (
              <option key={step} value={step}>
                {t("salesCycle.startsAt", { step: numberWord(step) })}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
    </div>
  );
}

/**
 * Which charts a query of this shape can be drawn as: a single number (or the
 * records themselves), groups, or a series over time. A pie shares out a
 * count or a sum; a second grouping is stacked columns or a table.
 */
function vizFor(shape: "metric" | "groups" | "series", fn: string, split: boolean): Viz[] {
  // A rate is a share of each group: no list of records, no pie, no funnel.
  if (fn === "rate") return shape === "metric" ? ["number", "table"] : shape === "series" ? ["line", "column", "table"] : ["bar", "column", "table"];
  if (shape === "metric") return ["number", "list", "table"];
  if (shape === "series") return ["line", "column", "table"];
  if (split) return ["column", "table"];
  return ["bar", "pie", "funnel", "column", "table"].filter((v) => v !== "pie" || fn === "count" || fn === "sum") as Viz[];
}

type Filter = { field: string; op: string; value?: unknown };
/**
 * A report widget read back into the builder's choices, for a card's
 * Configure panel (Corwin): what the choices cannot show (a filter of
 * another kind, an owner, a pipeline, an order) is kept as it was.
 */
function seedFrom(initial: Draft | undefined, catalog: BuilderCatalog) {
  const config = initial?.kind === "report" ? (initial.config as { query: Record<string, any>; viz: Viz; ownPeriod?: boolean; orderBy?: string }) : undefined;
  if (!initial || !config) return null;
  const q = config.query;
  const fields = catalog.objects.find((o) => o.key === q.object)?.fields ?? [];
  const fn: string = q.measure?.fn ?? "count";
  const named = fn === "rate" ? (catalog.rates ?? []).find((r) => JSON.stringify(r.match) === JSON.stringify(q.measure.match)) : undefined;
  const all: Filter[] = (q.filters ?? []).filter((f: Filter) => !named?.filters?.some((n) => JSON.stringify(n) === JSON.stringify(f)));
  const shown = (f: Filter) => f.op === "is" && Boolean(fields.find((x) => x.key === f.field)?.options?.length);
  const match = fn === "rate" && !named ? (q.measure.match?.[0] as Filter | undefined) : undefined;
  const { object: _o, measure: _m, groupBy, splitBy, dateRange, filters: _f, limit, ...rest } = q;
  return {
    object: q.object as string,
    fn,
    measureField: (q.measure?.field as string) ?? "",
    groupField: (groupBy?.field as string) ?? "",
    bucket: (groupBy?.bucket as string) ?? "",
    splitField: (splitBy?.field as string) ?? "",
    dateField: (dateRange?.field as string) ?? "",
    period: config.ownPeriod ? ((dateRange?.preset as string) ?? "this_month") : "dashboard",
    viz: config.viz,
    orderBy: config.orderBy ?? "",
    rows: config.viz === "list" ? ((limit as number) ?? 10) : 10,
    title: initial.title,
    size: sizeOf(initial.w as Width),
    rateKey: named?.key ?? (fn === "rate" ? "custom" : undefined),
    matchField: match?.field ?? "",
    matchValue: match?.value === undefined ? "" : String(match.value),
    filterRows: all.filter(shown).map((f) => ({ field: f.field, value: String(f.value) })),
    kept: { ...rest, ...(config.viz !== "list" && limit ? { limit } : {}) } as Record<string, unknown>,
    keptFilters: all.filter((f) => !shown(f)),
  };
}

export function Build({ catalog, onChange, initial }: { catalog: BuilderCatalog; onChange: (d: Draft | null) => void; initial?: Draft }) {
  const t = useTranslations("dashboards");
  const [seed] = useState(() => seedFrom(initial, catalog));
  const [object, setObject] = useState(seed?.object ?? catalog.objects[0]?.key ?? "lead");
  const [fn, setFn] = useState(seed?.fn ?? "count");
  const [measureField, setMeasureField] = useState(seed?.measureField ?? "");
  const [groupField, setGroupField] = useState(seed?.groupField ?? "");
  const [splitField, setSplitField] = useState(seed?.splitField ?? "");
  const [orderBy, setOrderBy] = useState(seed?.orderBy ?? "");
  const [rows, setRows] = useState(seed?.rows ?? 10);
  const [bucket, setBucket] = useState(seed?.bucket ?? "");
  const [dateField, setDateField] = useState(seed?.dateField ?? "");
  const [period, setPeriod] = useState(seed?.period ?? "dashboard");
  const [viz, setViz] = useState<Viz>(seed?.viz ?? "number");
  const [title, setTitle] = useState(seed?.title ?? "");
  const [size, setSize] = useState<Size>(seed?.size ?? "medium");
  // A rate: one the builder names, or a custom one matching a field's value.
  const rates = catalog.rates ?? [];
  const [rateKey, setRateKey] = useState(seed?.rateKey ?? rates[0]?.key ?? "custom");
  const [matchField, setMatchField] = useState(seed?.matchField ?? "");
  const [matchValue, setMatchValue] = useState(seed?.matchValue ?? "");
  // Only the records whose field is a value (Corwin: build the standup's numbers on screen, as the presets do).
  const [filterRows, setFilterRows] = useState<Array<{ field: string; value: string }>>(seed?.filterRows ?? []);
  // What the choices cannot show, kept while the record type stays the same.
  const [kept, setKept] = useState<{ query: Record<string, unknown>; filters: Filter[] }>({ query: seed?.kept ?? {}, filters: seed?.keptFilters ?? [] });

  const fields = catalog.objects.find((o) => o.key === object)?.fields ?? [];
  const named = fn === "rate" ? rates.find((r) => r.key === rateKey) : undefined;
  const matchOptions = fields.find((f) => f.key === matchField)?.options ?? [];
  const filterable = fields.filter((f) => f.options?.length);
  const groupable = fields.filter((f) => f.group || f.date);
  const isDate = fields.find((f) => f.key === groupField)?.date ?? false;
  const shape = !groupField ? "metric" : isDate ? "series" : "groups";
  // A second grouping adds up to its group, so it splits a count or a sum of groups by a field.
  const canSplit = shape === "groups" && (fn === "count" || fn === "sum");
  const split = canSplit && splitField && splitField !== groupField ? splitField : "";
  const allowed = vizFor(shape, fn, Boolean(split));
  const shownViz = allowed.includes(viz) ? viz : allowed[0]!;
  const list = shownViz === "list";

  useEffect(() => {
    if (fn !== "count" && fn !== "rate" && !measureField) return onChange(null);
    if (fn === "rate" && !named && !(matchField && matchValue)) return onChange(null);
    if (groupField && isDate && !bucket) return onChange(null);
    // A yes/no condition matches true or false, any other its value as text.
    const typed = (value: string) => (value === "true" ? true : value === "false" ? false : value);
    const custom = { field: matchField, op: "is", value: typed(matchValue) };
    const filters = [
      ...(named?.filters ?? []),
      ...kept.filters,
      ...filterRows.filter((f) => f.field && f.value).map((f) => ({ field: f.field, op: "is", value: typed(f.value) })),
    ];
    const query = {
      ...kept.query,
      object,
      // A list shows records, so it counts them.
      measure:
        fn === "rate"
          ? { fn: "rate", match: named ? named.match : [custom] }
          : fn === "count" || list
            ? { fn: "count" }
            : { fn, field: measureField },
      ...(filters.length > 0 ? { filters } : {}),
      ...(groupField ? { groupBy: { field: groupField, ...(isDate ? { bucket } : {}) } } : {}),
      ...(split ? { splitBy: { field: split } } : {}),
      ...(dateField ? { dateRange: { field: dateField, preset: period === "dashboard" ? "this_month" : period } } : {}),
      ...(shownViz === "funnel" ? { sort: "natural" } : {}),
      ...(list && rows !== 10 ? { limit: rows } : {}),
    };
    const label = named?.title ?? catalog.objects.find((o) => o.key === object)?.label ?? object;
    onChange({
      kind: "report",
      title: title.trim() || label,
      w: SIZE_WIDTH[size],
      config: {
        query,
        viz: shownViz,
        ...(dateField && period !== "dashboard" ? { ownPeriod: true } : {}),
        ...(list && orderBy ? { orderBy } : {}),
      },
    });
  }, [object, fn, measureField, groupField, split, list, rows, orderBy, bucket, dateField, period, shownViz, title, size, isDate, catalog, onChange, named, matchField, matchValue, filterRows, kept]);

  /** A named rate counts its own records, dated its own way; the reader still groups and charts it. */
  const pickRate = (key: string) => {
    setRateKey(key);
    const rate = rates.find((r) => r.key === key);
    if (!rate) return;
    setObject(rate.object);
    setDateField(rate.dateField);
    setMeasureField("");
    setSplitField("");
  };

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <Field label={t("build.object")}>
        <Select
          value={object}
          onChange={(event) => {
            setObject(event.target.value);
            // A named rate is of its own record type: another type makes it a custom one.
            if (named) setRateKey("custom");
            setMatchField("");
            setMeasureField("");
            setGroupField("");
            setSplitField("");
            setOrderBy("");
            setDateField("");
            setFilterRows([]);
            setKept({ query: {}, filters: [] });
          }}
        >
          {catalog.objects.map((o) => (
            <option key={o.key} value={o.key}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("build.measure")}>
        <Select
          value={fn}
          onChange={(event) => {
            setFn(event.target.value);
            // Distinct counts other fields than a sum does.
            setMeasureField("");
            if (event.target.value === "rate") pickRate(rateKey);
          }}
        >
          {["count", "distinct", "rate", "sum", "avg", "min", "max"].map((f) => (
            <option key={f} value={f}>
              {t(`build.fn.${f}`)}
            </option>
          ))}
        </Select>
      </Field>
      {fn === "rate" ? (
        <>
          <Field label={t("build.rate")} hint={named?.description}>
            <Select value={rateKey} onChange={(event) => pickRate(event.target.value)}>
              {rates.map((r) => (
                <option key={r.key} value={r.key}>
                  {r.title}
                </option>
              ))}
              <option value="custom">{t("build.customRate")}</option>
            </Select>
          </Field>
          {named ? null : (
            <>
              <Field label={t("build.matchField")}>
                <Select
                  value={matchField}
                  onChange={(event) => {
                    setMatchField(event.target.value);
                    setMatchValue("");
                  }}
                >
                  <option value="">{t("build.choose")}</option>
                  {fields.filter((f) => f.options?.length).map((f) => (
                    <option key={f.key} value={f.key}>
                      {f.label}
                    </option>
                  ))}
                </Select>
              </Field>
              {matchField ? (
                <Field label={t("build.matchValue")}>
                  <Select value={matchValue} onChange={(event) => setMatchValue(event.target.value)}>
                    <option value="">{t("build.choose")}</option>
                    {matchOptions.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : null}
            </>
          )}
        </>
      ) : fn !== "count" ? (
        <Field label={t("build.measureField")}>
          <Select value={measureField} onChange={(event) => setMeasureField(event.target.value)}>
            <option value="">{t("build.choose")}</option>
            {fields.filter((f) => (fn === "distinct" ? f.distinct : f.measure)).map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      <fieldset className="space-y-2 sm:col-span-2">
        <legend className="mb-1 text-sm font-medium">{t("build.filters")}</legend>
        {filterRows.map((row, i) => {
          const set = (next: { field: string; value: string }) => setFilterRows(filterRows.map((r, j) => (j === i ? next : r)));
          return (
            <div key={i} className="flex items-center gap-2">
              <Select aria-label={t("build.filters")} value={row.field} onChange={(event) => set({ field: event.target.value, value: "" })}>
                <option value="">{t("build.choose")}</option>
                {filterable.map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.label}
                  </option>
                ))}
              </Select>
              <Select aria-label={t("build.matchValue")} value={row.value} disabled={!row.field} onChange={(event) => set({ ...row, value: event.target.value })}>
                <option value="">{t("build.choose")}</option>
                {(filterable.find((f) => f.key === row.field)?.options ?? []).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
              <IconButton type="button" aria-label={t("build.removeFilter")} onClick={() => setFilterRows(filterRows.filter((_, j) => j !== i))}>
                <X className="size-4" aria-hidden />
              </IconButton>
            </div>
          );
        })}
        {kept.filters.map((f, i) => (
          <p key={`kept-${i}`} className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">
              {fields.find((x) => x.key === f.field)?.label ?? f.field} {f.op.replace(/_/g, " ")} {f.value === undefined ? "" : Array.isArray(f.value) ? f.value.join(", ") : String(f.value)}
            </span>
            <IconButton type="button" aria-label={t("build.removeFilter")} onClick={() => setKept({ ...kept, filters: kept.filters.filter((_, j) => j !== i) })}>
              <X className="size-4" aria-hidden />
            </IconButton>
          </p>
        ))}
        {filterable.length > 0 && filterRows.length < 5 ? (
          <button type="button" className={buttonClass({ variant: "secondary", size: "sm" })} onClick={() => setFilterRows([...filterRows, { field: "", value: "" }])}>
            <Plus className="size-4" aria-hidden />
            {t("build.addFilter")}
          </button>
        ) : null}
      </fieldset>
      <Field label={t("build.groupBy")}>
        <Select value={groupField} onChange={(event) => setGroupField(event.target.value)}>
          <option value="">{t("build.noGroup")}</option>
          {groupable.map((f) => (
            <option key={f.key} value={f.key}>
              {f.label}
            </option>
          ))}
        </Select>
      </Field>
      {canSplit ? (
        <Field label={t("build.splitBy")}>
          <Select value={split} onChange={(event) => setSplitField(event.target.value)}>
            <option value="">{t("build.noSplit")}</option>
            {fields
              .filter((f) => f.group && !f.date && f.key !== groupField)
              .map((f) => (
                <option key={f.key} value={f.key}>
                  {f.label}
                </option>
              ))}
          </Select>
        </Field>
      ) : null}
      {isDate ? (
        <Field label={t("build.bucket")}>
          <Select value={bucket} onChange={(event) => setBucket(event.target.value)}>
            <option value="">{t("build.choose")}</option>
            {BUCKETS.map((b) => (
              <option key={b} value={b}>
                {t(`build.buckets.${b}`)}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      <Field label={t("build.dateField")} hint={t("build.dateFieldHint")}>
        <Select value={dateField} onChange={(event) => setDateField(event.target.value)}>
          <option value="">{t("build.noDate")}</option>
          {fields.filter((f) => f.date).map((f) => (
            <option key={f.key} value={f.key}>
              {f.label}
            </option>
          ))}
        </Select>
      </Field>
      {dateField ? (
        <Field label={t("build.period")}>
          <Select value={period} onChange={(event) => setPeriod(event.target.value)}>
            <option value="dashboard">{t("build.dashboardPeriod")}</option>
            {DATE_PRESETS.filter((p) => p !== "all_time").map((p) => (
              <option key={p} value={p}>
                {t(`presets.${p}`)}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      <Field label={t("build.viz")}>
        <Select value={shownViz} onChange={(event) => setViz(event.target.value as Viz)}>
          {VIZ.filter((v) => allowed.includes(v)).map((v) => (
            <option key={v} value={v}>
              {t(`viz.${v}`)}
            </option>
          ))}
        </Select>
      </Field>
      {list ? (
        <>
          <Field label={t("build.orderBy")}>
            <Select value={orderBy} onChange={(event) => setOrderBy(event.target.value)}>
              <option value="">{t("build.newestFirst")}</option>
              {fields
                .filter((f) => f.date || f.measure)
                .map((f) => (
                  <option key={f.key} value={f.key}>
                    {t("build.highestFirst", { field: f.label })}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label={t("build.rows")}>
            <Input
              type="number"
              min={1}
              max={50}
              value={rows}
              onChange={(event) => setRows(Math.min(50, Math.max(1, Math.round(Number(event.target.value)) || 10)))}
            />
          </Field>
        </>
      ) : null}
      <Field label={t("size")}>
        <Select value={size} onChange={(event) => setSize(event.target.value as Size)}>
          {SIZES.map((s) => (
            <option key={s} value={s}>
              {t(`sizes.${s}`)}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("widgetTitle")} className="sm:col-span-2">
        <Input value={title} maxLength={80} onChange={(event) => setTitle(event.target.value)} />
      </Field>
    </div>
  );
}
