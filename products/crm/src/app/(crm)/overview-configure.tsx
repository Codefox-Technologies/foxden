"use client";

import { useCallback, useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowUp, Copy, RotateCcw, X } from "lucide-react";
import { buttonClass, IconButton } from "@brand/react/controls";
import { useKeydown } from "@brand/react/use-keydown";
import { Field, Input, Select, Textarea } from "@/components/ui";
import { BUILTIN_PARAMS, SIZE_WIDTH, SIZES, sizeOf, type BuiltinId, type Size, type Widget, type Width } from "@/modules/dashboards/spec";
import {
  OVERVIEW_CARD_OPTIONS,
  OVERVIEW_CARD_RANGES,
  OVERVIEW_CARDS,
  isOverviewWidget,
  overviewCardShown,
  type OverviewCardConfig,
  type OverviewCardRange,
  type OverviewLayout,
  type OverviewPart,
  type OverviewSlot,
  type OverviewWidgetKey,
} from "@/modules/settings/overview-cards";
import { Build, SalesOptions, type BuilderCatalog, type Draft } from "./dashboard/widget-builder";
import { useRecordWords } from "@/components/record-words";
import { useTranslations } from "next-intl";

const SIZE_NAMES: Record<Size, string> = { small: "Small", medium: "Medium", large: "Large", full: "Full width" };

/**
 * A card's Configure panel (Corwin: "properly configurable", "a side
 * panel, not a full-page form"): beside the page, which stays in view, so
 * the card itself shows each change as it is made. What it offers is what the
 * card has, and nothing it does not: one of the Overview's own cards its
 * title, its period, its parts to show and order, and its rows; a report card
 * the builder's measure, field, filters, grouping, chart and period; a ready-made
 * card its own settings (pipeline, target period, rows, how a Sales cycle number
 * is drawn). Nothing is saved until Done on the edit bar.
 */
export function OverviewConfigure({
  slot,
  name,
  layout,
  catalog,
  onChange,
  onClose,
  onReset,
  canReset,
  resets,
  onDuplicate,
}: {
  slot: OverviewSlot;
  name: string;
  layout: OverviewLayout;
  catalog: BuilderCatalog | null;
  onChange: (next: OverviewLayout) => void;
  onClose: () => void;
  onReset: () => void;
  canReset: boolean;
  /** How many times Reset was pressed, which seeds the builder again. */
  resets: number;
  onDuplicate?: () => void;
}) {
  const titleId = useId();
  const box = useRef<HTMLElement>(null);
  useEffect(() => box.current?.focus(), [slot]);
  // Escape closes the panel, not edit mode, wherever focus is (the edit bar stands down while it is open).
  useKeydown((event) => {
    if (event.key !== "Escape" || event.defaultPrevented || (event.target as HTMLElement | null)?.closest("select")) return;
    if (document.querySelector(".fx-popover:not([data-leaving])")) return;
    event.preventDefault();
    onClose();
  });
  const widget = layout.widgets.find((w) => w.id === slot);
  // A new layout with this widget as `next`; the builder hands a whole draft back on every change.
  const setWidget = useCallback(
    (next: Partial<Widget>) => onChange({ ...layout, widgets: layout.widgets.map((w) => (w.id === slot ? ({ ...w, ...next } as Widget) : w)) }),
    [layout, slot, onChange],
  );
  const fromBuilder = useCallback(
    (draft: Draft | null) => {
      if (!draft) return;
      const next = { title: draft.title, w: draft.w as Width, config: draft.config } as Partial<Widget>;
      if (JSON.stringify({ title: widget?.title, w: widget?.w, config: widget?.config }) !== JSON.stringify(next)) setWidget(next);
    },
    [setWidget, widget],
  );

  // On the body: the page's own wrapper is transformed (its entrance), which would pin a fixed panel to it.
  return createPortal(
    <aside
      ref={box}
      tabIndex={-1}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      data-overview-configure=""
      data-edit-panel=""
      // Under the edit bar, so Cancel and Done stay in reach.
      className="fixed top-[4.25rem] right-2 bottom-2 z-40 flex w-[calc(100%-1rem)] max-w-[26rem] flex-col rounded-xl border border-border bg-card shadow-xl outline-none"
    >
      <header className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
        <div className="min-w-0">
          <h2 id={titleId} className="truncate text-base font-semibold">Configure {name}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">The card shows each change. Done on the edit bar saves them.</p>
        </div>
        <IconButton type="button" aria-label="Close" onClick={onClose} className="size-8">
          <X className="size-4" aria-hidden />
        </IconButton>
      </header>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
        {isOverviewWidget(slot) ? (
          <OwnCard card={slot} layout={layout} onChange={onChange} />
        ) : !widget ? null : widget.kind === "report" ? (
          catalog ? (
            // Keyed by the card and its resets, so Reset seeds the builder again.
            <Build key={`${slot}-${resets}`} catalog={catalog} initial={widget as unknown as Draft} onChange={fromBuilder} />
          ) : (
            <p className="text-sm text-muted-foreground">Loading the fields…</p>
          )
        ) : (
          <>
            <TitleAndSize title={widget.title} w={widget.w} onChange={setWidget} />
            {widget.kind === "builtin" ? (
              <BuiltinOptions widget={widget} catalog={catalog} onChange={(config) => setWidget({ config } as Partial<Widget>)} />
            ) : (
              <Field label="Text">
                <Textarea rows={6} maxLength={2000} value={widget.config.text} onChange={(event) => setWidget({ config: { text: event.target.value } } as Partial<Widget>)} />
              </Field>
            )}
          </>
        )}
      </div>
      <footer className="flex flex-wrap items-center gap-2 border-t border-border px-5 py-3">
        {onDuplicate ? (
          <button type="button" className={buttonClass({ variant: "secondary", size: "sm" })} onClick={onDuplicate}>
            <Copy className="size-4" aria-hidden />
            Duplicate card
          </button>
        ) : null}
        <button type="button" className={buttonClass({ variant: "ghost", size: "sm" })} disabled={!canReset} onClick={onReset}>
          <RotateCcw className="size-4" aria-hidden />
          Reset this card
        </button>
        <button type="button" className={buttonClass({ variant: "primary", size: "sm", className: "ml-auto" })} onClick={onClose}>
          Close
        </button>
      </footer>
    </aside>,
    document.body,
  );
}

function TitleAndSize({ title, w, onChange }: { title: string; w: Width; onChange: (next: Partial<Widget>) => void }) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <Field label="Title" className="sm:col-span-2">
        <Input value={title} maxLength={80} onChange={(event) => onChange({ title: event.target.value })} />
      </Field>
      <Field label="Size">
        <Select value={sizeOf(w)} onChange={(event) => onChange({ w: SIZE_WIDTH[event.target.value as Size] })}>
          {SIZES.map((size) => (
            <option key={size} value={size}>
              {SIZE_NAMES[size]}
            </option>
          ))}
        </Select>
      </Field>
    </div>
  );
}

/** A ready-made card's own settings: how a Sales cycle number is drawn and its period, and the pipeline, target period or rows it reads. */
function BuiltinOptions({ widget, catalog, onChange }: { widget: Extract<Widget, { kind: "builtin" }>; catalog: BuilderCatalog | null; onChange: (config: Extract<Widget, { kind: "builtin" }>["config"]) => void }) {
  const { builtin, params = {} } = widget.config;
  const reads = BUILTIN_PARAMS[builtin as BuiltinId] ?? [];
  const entry = catalog?.builtins.find((b) => b.id === builtin);
  const set = (next: Record<string, unknown>) => {
    const merged = Object.fromEntries(Object.entries({ ...params, ...next }).filter(([, v]) => v !== undefined && v !== ""));
    onChange({ builtin, ...(Object.keys(merged).length ? { params: merged } : {}) } as typeof widget.config);
  };
  const rows: ReactNode[] = [];
  if (entry?.group) {
    // The gallery's own choices; the card keeps its title and size.
    rows.push(<SalesOptions key="sales" entry={entry} draft={{ kind: "builtin", title: widget.title, w: widget.w, config: widget.config }} onChange={(d) => onChange(d.config as typeof widget.config)} />);
  }
  if (reads.includes("pipeline")) {
    rows.push(
      <Field key="pipeline" label="Pipeline">
        <Select value={params.pipeline ?? ""} onChange={(event) => set({ pipeline: event.target.value || undefined })}>
          <option value="">The default pipeline</option>
          {(catalog?.pipelines ?? []).map((p) => (
            <option key={p.slug} value={p.slug}>
              {p.name}
            </option>
          ))}
        </Select>
      </Field>,
    );
  }
  if (reads.includes("targetPeriod")) {
    rows.push(
      <Field key="targetPeriod" label="Target period">
        <Select value={params.targetPeriod ?? "month"} onChange={(event) => set({ targetPeriod: event.target.value === "month" ? undefined : event.target.value })}>
          <option value="month">Month</option>
          <option value="quarter">Quarter</option>
          <option value="year">Year</option>
        </Select>
      </Field>,
    );
  }
  if (reads.includes("limit")) {
    rows.push(
      <Field key="limit" label="Rows" hint="From 1 to 20.">
        <Input type="number" min={1} max={20} value={params.limit ?? 8} onChange={(event) => set({ limit: Math.min(20, Math.max(1, Math.round(Number(event.target.value)) || 8)) })} />
      </Field>,
    );
  }
  return rows.length ? <div className="space-y-3">{rows}</div> : <p className="text-sm text-muted-foreground">This card has no settings of its own beyond its title and size. It counts over the Overview's dates and person.</p>;
}

/** The parts in the panel's order: those somebody ordered, then the rest as the card has them. */
function partOrder(options: OverviewPart[], config: OverviewCardConfig | undefined): string[] {
  const ids = options.map((p) => p.id);
  return [...new Set([...(config?.parts ?? []).filter((id) => ids.includes(id)), ...ids])];
}

/** One of the Overview's own cards: its title, period, rows and parts, each only where the card has it. */
function OwnCard({ card, layout, onChange }: { card: OverviewWidgetKey; layout: OverviewLayout; onChange: (next: OverviewLayout) => void }) {
  const options = OVERVIEW_CARD_OPTIONS[card];
  const config = layout.cards?.[card] ?? {};
  // Its title and parts in the instance's words for a lead and an opportunity (Corwin).
  const words = useRecordWords();
  const tr = useTranslations("dashboards");
  const set = (patch: Partial<OverviewCardConfig>) => {
    const next = Object.fromEntries(Object.entries({ ...config, ...patch }).filter(([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0))) as OverviewCardConfig;
    const cards = { ...layout.cards };
    if (Object.keys(next).length) cards[card] = next;
    else delete cards[card];
    onChange({ ...layout, cards });
  };
  const parts = options.parts ?? [];
  const order = partOrder(parts, config);
  const shown = (part: OverviewPart) => (part.card ? !layout.off.includes(part.card) : !config.hidden?.includes(part.id));
  const toggle = (part: OverviewPart, on: boolean) => {
    if (part.card) {
      onChange({ ...layout, off: on ? layout.off.filter((k) => k !== part.card) : [...layout.off, part.card] });
    } else {
      set({ hidden: on ? config.hidden?.filter((id) => id !== part.id) : [...(config.hidden ?? []), part.id] });
    }
  };
  /** A step up or down among the parts of its own group; the nested ones go with the part they sit in. */
  const move = (id: string, by: -1 | 1) => {
    const part = parts.find((p) => p.id === id)!;
    const peers = order.filter((other) => {
      const p = parts.find((x) => x.id === other)!;
      return !p.nested && p.group === part.group;
    });
    const at = peers.indexOf(id);
    const swap = peers[at + by];
    if (!swap) return;
    const next = [...order];
    next[next.indexOf(id)] = swap;
    next[order.indexOf(swap)] = id;
    set({ parts: next });
  };
  const groups = [...new Set(parts.map((p) => p.group ?? ""))];
  const within = (part: OverviewPart) => {
    if (!part.card) return undefined;
    const meta = OVERVIEW_CARDS.find((c) => c.key === part.card);
    return meta && "within" in meta ? meta.within : undefined;
  };

  return (
    <>
      {options.title ? (
        <Field label="Title">
          <Input value={config.title ?? ""} placeholder={words(options.title)} maxLength={80} onChange={(event) => set({ title: event.target.value.trim() ? event.target.value : undefined })} />
        </Field>
      ) : null}
      {options.range ? (
        <Field label="Period" hint="A card with a period of its own leaves the page's heading and says its dates.">
          <Select value={config.range ?? ""} onChange={(event) => set({ range: (event.target.value || undefined) as OverviewCardRange | undefined })}>
            <option value="">Follow the page's dates</option>
            {OVERVIEW_CARD_RANGES.map((range) => (
              <option key={range} value={range}>
                {tr(`ranges.${range}`)}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      {options.limit ? (
        <Field label="Tasks listed" hint={`From ${options.limit.min} to ${options.limit.max}.`}>
          <Input
            type="number"
            min={options.limit.min}
            max={options.limit.max}
            value={config.limit ?? options.limit.fallback}
            onChange={(event) => {
              const n = Math.min(options.limit!.max, Math.max(options.limit!.min, Math.round(Number(event.target.value)) || options.limit!.fallback));
              set({ limit: n === options.limit!.fallback ? undefined : n });
            }}
          />
        </Field>
      ) : null}
      {groups.map((group) => {
        const rows = order.map((id) => parts.find((p) => p.id === id)!).filter((p) => (p.group ?? "") === group && !p.nested);
        if (!rows.length) return null;
        const peers = rows.map((p) => p.id);
        const line = (part: OverviewPart, nested = false) => {
          const parentOff = nested && part.card ? !overviewCardShown(layout.off, within(part) as never) : false;
          return (
            <li key={part.id} className={`flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-[var(--fx-hover,var(--fx-accent-soft))] ${nested ? "ml-6" : ""}`}>
              <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                <input type="checkbox" checked={shown(part)} disabled={parentOff} onChange={(event) => toggle(part, event.target.checked)} />
                <span className="truncate">{words(part.name)}</span>
              </label>
              {nested ? null : (
                <>
                  <IconButton type="button" aria-label={`Move ${part.name} up`} className="size-7" disabled={peers.indexOf(part.id) === 0} onClick={() => move(part.id, -1)}>
                    <ArrowUp className="size-3.5" aria-hidden />
                  </IconButton>
                  <IconButton type="button" aria-label={`Move ${part.name} down`} className="size-7" disabled={peers.indexOf(part.id) === peers.length - 1} onClick={() => move(part.id, 1)}>
                    <ArrowDown className="size-3.5" aria-hidden />
                  </IconButton>
                </>
              )}
            </li>
          );
        };
        return (
          <fieldset key={group} className="space-y-1">
            <legend className="mb-1 text-sm font-medium">{group || "What it shows"}</legend>
            <ul className="space-y-0.5">
              {rows.flatMap((part) => [line(part), ...parts.filter((p) => p.nested && within(p) === part.card).map((p) => line(p, true))])}
            </ul>
          </fieldset>
        );
      })}
      {!options.title && !options.range && !options.limit && !parts.length ? <p className="text-sm text-muted-foreground">This card has nothing to set.</p> : null}
      <p className="text-xs text-muted-foreground">Full width: the Overview's own cards take the whole row.</p>
    </>
  );
}
