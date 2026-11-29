import Link from "next/link";
import { DatePicker } from "@brand/react/DateField";
import { getTranslations } from "next-intl/server";
import { CalendarRange, X } from "lucide-react";
import { businessWallClock } from "@/common/business-days";
import { FilterForm } from "@/components/filter-form";
import { PeriodPicker } from "@/components/period-picker";
import { Button, Input } from "@/components/ui";
import { addDays } from "@/common/date-math";
import type { Window } from "@/modules/dashboards/period";
import { DASHBOARD_RANGES, DEFAULT_RANGE, type DashboardFilters } from "@/modules/dashboards/spec";
import { COUNTRIES, COUNTRY_NAMES, UNKNOWN, UNKNOWN_LABEL } from "@/common/countries";
import { FiltersPopup } from "./filters-popup";
import { datesLabel } from "./viz";

/** A URL's query from values that may repeat (several reps, several lead sources, several countries). */
type FilterQuery = Record<string, string | string[] | undefined>;

export function filterHref(path: string, query: FilterQuery): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) for (const one of [value ?? []].flat()) if (one) search.append(key, one);
  const text = search.toString();
  return text ? `${path}?${text}` : path;
}

/**
 * A dashboard's filters (Bastian: "filter by a specific rep or lead
 * source", "per rep and for the team or maybe even for a few reps in
 * isolation"): the period as a row of choices, then one chip for each filter
 * that narrows the page, each with its × to drop it, and the "Filters" popup
 * for the rest (the team, one rep or a few; lead sources; countries; campaign;
 * industry; pipeline; currency; the comparison). Every value is said out loud
 * (owner=anyone, `*`), because an empty one would fall back to the
 * dashboard's saved filter rather than clear it. Its parameter is `range`;
 * the built-in page keeps its own `?period=`.
 */
export async function DashboardFilterBar({
  path,
  editing,
  filters,
  people,
  leadSources,
  campaigns = [],
  industries = [],
  pipelines,
  currencies,
  window,
  previous,
  now,
}: {
  path: string;
  editing: boolean;
  filters: DashboardFilters;
  people: Array<{ id: string; name: string }>;
  leadSources: Array<{ value: string; label: string }>;
  /** The calls' dialer campaigns and the industries in use; a facet shows only when there is a choice. */
  campaigns?: string[];
  industries?: string[];
  /** Offered only when there is more than one to choose from. */
  pipelines: Array<{ slug: string; name: string }>;
  currencies: string[];
  /** The period the widgets count over, and the one before when comparing: business days, `to` the day after. */
  window: Window;
  previous?: Window;
  now: Date;
}) {
  const t = await getTranslations("dashboards");
  const range = filters.range ?? DEFAULT_RANGE;
  const edit = editing ? "1" : undefined;
  const lastDay = addDays(window.to, -1);
  const owners = [filters.owner ?? []].flat().filter((o) => o !== "anyone");
  const sources = [filters.leadSource ?? []].flat();
  const countries = filters.country ?? [];
  const values = {
    owner: owners.length > 0 ? owners : "anyone",
    leadSource: sources.length > 0 ? sources : "*",
    country: countries.length > 0 ? countries : "*",
    campaign: filters.campaign ?? "*",
    industry: filters.industry ?? "*",
    pipeline: filters.pipeline ?? "*",
    currency: filters.currency ?? "*",
    compare: filters.compare ? "1" : "0",
  };
  const dates = { range, from: range === "custom" ? filters.from : undefined, to: range === "custom" ? filters.to : undefined };
  const href = (change: FilterQuery) => filterHref(path, { ...values, ...dates, edit, ...change });
  const rangeHref = (next: string) =>
    href({
      range: next,
      // Any two dates opens on the dates on screen, which the reader then changes.
      from: next === "custom" ? window.from : undefined,
      to: next === "custom" ? lastDay : undefined,
    });
  const label = (w: Window) => datesLabel({ from: businessWallClock(w.from, "00:00"), to: businessWallClock(w.to, "00:00") }, now);
  const personName = (id: string) => (id === "me" ? t("filters.me") : (people.find((p) => p.id === id)?.name ?? t("onePerson")));

  // One chip per value that narrows the page; its × drops that value only.
  const chips = [
    ...owners.map((o) => ({ key: `owner:${o}`, text: personName(o), off: href({ owner: owners.length > 1 ? owners.filter((x) => x !== o) : "anyone" }) })),
    ...sources.map((s) => ({
      key: `source:${s}`,
      text: leadSources.find((l) => l.value === s)?.label ?? s,
      off: href({ leadSource: sources.length > 1 ? sources.filter((x) => x !== s) : "*" }),
    })),
    ...countries.map((c) => ({
      key: `country:${c}`,
      text: c === UNKNOWN ? UNKNOWN_LABEL : (COUNTRY_NAMES[c] ?? c),
      off: href({ country: countries.length > 1 ? countries.filter((x) => x !== c) : "*" }),
    })),
    ...(filters.campaign ? [{ key: "campaign", text: `${t("filters.campaign")}: ${filters.campaign}`, off: href({ campaign: "*" }) }] : []),
    ...(filters.industry ? [{ key: "industry", text: `${t("filters.industry")}: ${filters.industry}`, off: href({ industry: "*" }) }] : []),
    ...(filters.pipeline
      ? [{ key: "pipeline", text: pipelines.find((p) => p.slug === filters.pipeline)?.name ?? filters.pipeline, off: href({ pipeline: "*" }) }]
      : []),
    ...(filters.currency ? [{ key: "currency", text: filters.currency, off: href({ currency: "*" }) }] : []),
    ...(previous ? [{ key: "compare", text: t("filters.comparedWith", { dates: label(previous) }), off: href({ compare: "0" }) }] : []),
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <PeriodPicker
          label={t("filters.period")}
          moreLabel={t("moreRanges")}
          value={range}
          options={DASHBOARD_RANGES.map((r) => ({ value: r, label: t(`ranges.${r}`), href: rangeHref(r) }))}
        />
        <FiltersPopup
          path={path}
          carried={{ edit, ...dates }}
          values={{
            owners,
            leadSources: sources,
            countries,
            campaign: filters.campaign ?? "",
            industry: filters.industry ?? "",
            pipeline: filters.pipeline ?? "",
            currency: filters.currency ?? "",
            compare: Boolean(filters.compare),
          }}
          people={people.map((p) => ({ value: p.id, label: p.name }))}
          leadSources={leadSources}
          countries={[
            ...[...COUNTRIES].sort((a, b) => a.name.localeCompare(b.name)).map((c) => ({ value: c.code, label: c.name })),
            { value: UNKNOWN, label: UNKNOWN_LABEL },
          ]}
          campaigns={campaigns}
          industries={industries}
          pipelines={pipelines.map((p) => ({ value: p.slug, label: p.name }))}
          currencies={currencies}
          active={chips.length}
        />
      </div>
      {range === "custom" ? (
        <FilterForm action={path} className="flex flex-wrap items-end gap-3">
          {editing ? <input type="hidden" name="edit" value="1" /> : null}
          <input type="hidden" name="range" value="custom" />
          {Object.entries(values).flatMap(([key, value]) => [value].flat().map((one) => <input key={`${key}:${one}`} type="hidden" name={key} value={one} />))}
          <label className="space-y-1 text-xs">
            {t("filters.from")}
            <DatePicker name="from" defaultValue={filters.from ?? window.from} required />
          </label>
          <label className="space-y-1 text-xs">
            {t("filters.to")}
            <DatePicker name="to" defaultValue={filters.to ?? lastDay} required />
          </label>
          <Button type="submit" variant="secondary">
            {t("filters.apply")}
          </Button>
        </FilterForm>
      ) : null}
      {/* The one row of chips above the cards: the dates, then what narrows them. */}
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <CalendarRange size={14} aria-hidden className="shrink-0" />
        <strong className="mr-1 font-medium text-foreground">{label(window)}</strong>
        {owners.length === 0 ? <span className="rounded-full border border-border px-2.5 py-1">{t("filters.team")}</span> : null}
        {chips.map((chip) => (
          <Link
            key={chip.key}
            href={chip.off}
            scroll={false}
            aria-label={t("filters.remove", { what: chip.text })}
            className="inline-flex items-center gap-1 rounded-full border border-[var(--fx-accent)] bg-[var(--fx-accent-soft)] px-2.5 py-1 font-medium text-foreground hover:bg-card"
          >
            {chip.text}
            <X size={12} aria-hidden />
          </Link>
        ))}
      </div>
    </div>
  );
}
