"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { SlidersHorizontal } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@brand/react/Popover";
import { buttonClass } from "@brand/react/controls";
import { FilterForm } from "@/components/filter-form";
import { Select } from "@/components/ui";

type Option = { value: string; label: string };

/**
 * The dashboard's "Filters" popup (Bastian: "filter by a specific rep
 * or lead source", "per rep and for the team or maybe even for a few reps in
 * isolation"): the team, one rep or a few, one lead source or a few, the
 * countries (with a search: there are some 250), a campaign, an industry, the pipeline, the currency and the comparison, sent
 * together by Apply. Nobody ticked is the team (`owner=anyone`) and no source
 * ticked is every source (`*`), said out loud so a saved filter is cleared,
 * not kept.
 */
export function FiltersPopup({
  path,
  carried,
  values,
  people,
  leadSources,
  countries,
  campaigns,
  industries,
  pipelines,
  currencies,
  active,
}: {
  path: string;
  /** The period and the edit mode, sent along unchanged. */
  carried: Record<string, string | undefined>;
  values: { owners: string[]; leadSources: string[]; countries: string[]; campaign: string; industry: string; pipeline: string; currency: string; compare: boolean };
  people: Option[];
  leadSources: Option[];
  countries: Option[];
  campaigns: string[];
  industries: string[];
  pipelines: Option[];
  currencies: string[];
  /** How many filters narrow the dashboard now. */
  active: number;
}) {
  const t = useTranslations("dashboards");
  const [open, setOpen] = useState(false);
  const [owners, setOwners] = useState(values.owners);
  const [sources, setSources] = useState(values.leadSources);
  const [picked, setPicked] = useState(values.countries);
  const [find, setFind] = useState("");
  const toggle = (list: string[], value: string) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);
  const box = "flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-[var(--fx-hover,var(--fx-accent-soft))]";
  const group = (label: string, options: Option[], picked: string[], set: (next: string[]) => void, none: string, search?: ReactNode) => (
    <fieldset className="min-w-0">
      <legend className="mb-1 text-xs font-semibold text-foreground">{label}</legend>
      {search}
      <label className={box}>
        <input type="checkbox" checked={picked.length === 0} onChange={() => set([])} />
        {none}
      </label>
      <div className="max-h-44 overflow-y-auto">
        {options.map((o) => (
          <label key={o.value} className={box}>
            <input type="checkbox" checked={picked.includes(o.value)} onChange={() => set(toggle(picked, o.value))} />
            <span className="truncate">{o.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
  const select = (name: string, label: string, options: Option[], value: string, all: string) => (
    <label className="block space-y-1 text-xs font-semibold text-foreground">
      {label}
      <Select name={name} defaultValue={value || "*"} className="w-full">
        <option value="*">{all}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
    </label>
  );
  const asOptions = (list: string[]) => list.map((value) => ({ value, label: value }));

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className={buttonClass({ variant: "secondary" })}>
        <SlidersHorizontal className="size-4" aria-hidden />
        {t("filters.more")}
        {active > 0 ? <span className="fx-filter-count">{active}</span> : null}
      </PopoverTrigger>
      <PopoverContent className="fx-popover max-h-[min(40rem,calc(100dvh-16px))] w-[min(92vw,56rem)] max-w-[calc(100vw-16px)] p-4" aria-label={t("filters.more")}>
        {/* Apply closes it; the dashboard redraws under it. */}
        <div onSubmit={() => setOpen(false)}>
        <FilterForm action={path} className="space-y-4">
          {Object.entries(carried).map(([key, value]) => (value ? <input key={key} type="hidden" name={key} value={value} /> : null))}
          {owners.length === 0 ? <input type="hidden" name="owner" value="anyone" /> : owners.map((o) => <input key={o} type="hidden" name="owner" value={o} />)}
          {sources.length === 0 ? (
            <input type="hidden" name="leadSource" value="*" />
          ) : (
            sources.map((s) => <input key={s} type="hidden" name="leadSource" value={s} />)
          )}
          {picked.length === 0 ? (
            <input type="hidden" name="country" value="*" />
          ) : (
            picked.map((c) => <input key={c} type="hidden" name="country" value={c} />)
          )}
          {/* Reps, lead sources and countries side by side, so Apply stays in sight. */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {group(t("filters.reps"), [{ value: "me", label: t("filters.me") }, ...people], owners, setOwners, t("filters.team"))}
            {group(t("filters.leadSource"), leadSources, sources, setSources, t("filters.allSources"))}
            {group(
              t("filters.country"),
              // The ticked ones stay in sight whatever the search.
              countries.filter((c) => picked.includes(c.value) || c.label.toLowerCase().includes(find.trim().toLowerCase())),
              picked,
              setPicked,
              t("filters.allCountries"),
              <input
                type="search"
                value={find}
                onChange={(e) => setFind(e.target.value)}
                placeholder={t("filters.findCountry")}
                aria-label={t("filters.findCountry")}
                autoComplete="off"
                className="fx-filter-search mb-1 w-full"
              />,
            )}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {campaigns.length > 0 ? select("campaign", t("filters.campaign"), asOptions(campaigns), values.campaign, t("filters.allCampaigns")) : null}
            {industries.length > 0 ? select("industry", t("filters.industry"), asOptions(industries), values.industry, t("filters.allIndustries")) : null}
            {pipelines.length > 1 ? select("pipeline", t("filters.pipeline"), pipelines, values.pipeline, t("filters.defaultPipeline")) : null}
            {currencies.length > 1
              ? select("currency", t("filters.currency"), asOptions(currencies), values.currency, t("filters.defaultCurrency"))
              : null}
            <label className="block space-y-1 text-xs font-semibold text-foreground">
              {t("filters.compare")}
              <Select name="compare" defaultValue={values.compare ? "1" : "0"} className="w-full">
                <option value="0">{t("filters.compareOff")}</option>
                <option value="1">{t("filters.compareOn")}</option>
              </Select>
            </label>
          </div>
          <div className="flex justify-end">
            <button type="submit" className={buttonClass({ variant: "primary" })}>
              {t("filters.apply")}
            </button>
          </div>
        </FilterForm>
        </div>
      </PopoverContent>
    </Popover>
  );
}
