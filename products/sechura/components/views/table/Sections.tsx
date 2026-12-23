"use client";

import { useRef, useState, type ReactNode } from "react";
import { ChevronRight, Plus } from "lucide-react";
import type { GroupSummary } from "@/lib/core/query/list";
import type { FieldDef, ObjectTypeDef } from "@/lib/core/types";
import { formatDuration } from "@codefox/shared/format/index.ts";
import { ICON, ICON_SM } from "@/components/ui/icons";
import { formatDay } from "@/components/ui/DatePicker";
import { formatMoney, formatNumber } from "@/components/fields/format";
import type { SummaryKind } from "@/lib/core/views/types";
import type { Slot } from "./TableView";
import { defaultPlural } from "@/lib/core/roles";

/** Each piece is one grid row, so the table stays one ARIA grid. */

/** `nouns` is the type's plural. */
export const plural = (n: number, noun: string, nouns = defaultPlural(noun)) => `${n.toLocaleString("en-GB")} ${n === 1 ? noun : nouns}`;

export function GroupHeader({ label, count, collapsed, noun, nouns, distribution, looks, onToggle, select }: {
  label: string; count: number; collapsed: boolean; noun: string; nouns?: string;
  distribution: GroupSummary["stages"]; looks: StageLooks; onToggle: () => void;
  select?: ReactNode;
}) {
  return (
    <div role="rowheader" className="sx-group-head">
      {select}
      <button type="button" className="sx-group-fold" aria-expanded={!collapsed} aria-label={`${label} ${plural(count, noun, nouns)}`} onClick={onToggle}>
        <ChevronRight {...ICON} aria-hidden className="sx-chevron" />
      </button>
      <span className="sx-group-name" aria-hidden="true" title={label} onClick={onToggle}><span className="sx-group-title">{label}</span></span>
      <span className="sx-group-count" aria-hidden="true">{plural(count, noun, nouns)}</span>
      {collapsed && distribution && distribution.length > 0 && <DistributionBar stages={distribution} total={count} looks={looks} compact />}
    </div>
  );
}

export type StageLooks = ReadonlyMap<string, { label: string; colour: string }>;
export function stageLooksOf(defs: ObjectTypeDef, field: FieldDef | null | undefined): StageLooks {
  return new Map((field ? defs.stages.get(field.id) ?? [] : []).map((s) => [s.key, { label: s.label, colour: s.colour }]));
}

/** The numbers are in its label and on hover. */
export function DistributionBar({ stages, total, looks, compact = false }: { stages: NonNullable<GroupSummary["stages"]>; total: number; looks: StageLooks; compact?: boolean }) {
  const parts = stages.filter((s) => s.count > 0);
  const each = (s: (typeof parts)[number]) => `${looks.get(s.stage ?? "")?.label ?? "No stage"} ${s.count.toLocaleString("en-GB")} (${Math.round((s.count / Math.max(1, total)) * 100)}%)`;
  const label = parts.map(each).join(", ");
  return (
    <span className="sx-dist" data-compact={compact || undefined} role="img" aria-label={label}>
      {parts.map((s) => (
        <span key={s.stage ?? "~"} className="sx-dist-part" data-colour={looks.get(s.stage ?? "")?.colour ?? "grey"} style={{ flexGrow: s.count }} title={each(s)} />
      ))}
    </span>
  );
}

function sumText(f: FieldDef, v: number | null): string {
  if (v === null) return "";
  if (f.type === "currency" || (f.options.resultType === "currency")) return formatMoney(v, f.options.currency ?? "GBP");
  if (f.type === "duration") return formatDuration(v * 60, { minutes: true });
  return formatNumber(f, v);
}

function spanText(span: { min: string | null; max: string | null }): string {
  const d = (s: string) => formatDay(s.slice(0, 10));
  if (!span.min || !span.max) return "";
  const a = d(span.min), b = d(span.max);
  // This year's dates drop the year, as the cells do.
  const thisYear = ` ${new Date().getFullYear()}`;
  const short = (x: string) => (x.endsWith(thisYear) ? x.slice(0, -5) : x);
  if (a === b) return short(a);
  if (a.slice(-4) !== b.slice(-4)) return `${a} – ${b}`;
  const [da, ma] = [a.split(" ")[0], a.split(" ")[1]];
  if (ma === b.split(" ")[1]) return short(`${da} – ${b}`);
  return short(`${a.slice(0, -5)} – ${b}`);
}

export function valueLooksOf(defs: ObjectTypeDef, f: FieldDef): StageLooks {
  if (f.type === "status") return stageLooksOf(defs, f);
  if (f.type === "checkbox") return new Map([["true", { label: "Ticked", colour: "moss" }], ["false", { label: "Not ticked", colour: "grey" }]]);
  return new Map((f.options.choices ?? []).map((c) => [c.id, { label: c.label, colour: c.colour ?? "grey" }]));
}

const STAT_LABEL: Record<string, string> = { sum: "Sum", avg: "Avg", min: "Min", max: "Max", count: "Count" };

/**
 * `kinds` is each column's chosen figure (the view's `summaries`); without it: sums, date spans and the first
 * status's split.
 */
export function SummaryCells({ slots, defs, summary, distributionField, looks, kinds, group }: {
  slots: Slot[]; defs: ObjectTypeDef; summary: GroupSummary; distributionField: string | null; looks: StageLooks; kinds?: ReadonlyMap<string, SummaryKind>;
  /** Its column's foot is one bar in that value's colour. */
  group?: { field: string; key: unknown };
}) {
  return (
    <>
      {slots.map((slot) => {
        if ("spacer" in slot) return <div key={slot.spacer} aria-hidden="true" className="sx-col-spacer" />;
        const { col: c, ci, pin } = slot;
        const f = c.field;
        let content: ReactNode = null;
        let kind: string | undefined;
        const want = f ? kinds?.get(f.key) : undefined;
        const stat = (agg: string) => summary.stats?.[`${f!.key}:${agg}`];
        if (f && group && f.key === group.field && (f.type === "status" || f.type === "select") && summary.count > 0) {
          // Every row of the section holds the group's value: the bar is that value alone, no query needed.
          content = <DistributionBar stages={[{ stage: group.key === null || group.key === undefined ? null : String(group.key), count: summary.count }]} total={summary.count} looks={valueLooksOf(defs, f)} />;
          kind = "dist";
        }
        else if (f && (want === "sum" || (!kinds && f.key in summary.sums)) && f.key in summary.sums) { content = sumText(f, summary.sums[f.key] ?? null); kind = "sum"; }
        else if (f && want && ["avg", "min", "max", "count"].includes(want) && stat(want) !== undefined) {
          const v = stat(want);
          content = v === null || v === undefined ? "" : want === "count" ? Number(v).toLocaleString("en-GB")
            : typeof v === "string" ? spanText({ min: v, max: v }) : sumText(f, v);
          kind = want;
        }
        else if (f && (want === "span" || !kinds) && f.key in summary.spans) { const t = spanText(summary.spans[f.key]!); content = t ? <span className="sx-span-pill">{t}</span> : null; kind = "span"; }
        else if (f && f.key === distributionField && summary.stages && (!kinds || want === "distribution")) { content = <DistributionBar stages={summary.stages} total={summary.count} looks={looks} />; kind = "dist"; }
        else if (f && want === "distribution" && summary.splits?.[f.key]) {
          const vl = valueLooksOf(defs, f);
          content = <DistributionBar stages={summary.splits[f.key]!.map((x) => ({ stage: x.value === null ? null : String(x.value), count: x.count }))} total={summary.count} looks={vl} />;
          kind = "dist";
        }
        return (
          <div key={c.key} role="gridcell" aria-colindex={ci + 1} className="wl-cell sx-summary-cell" data-kind={kind} data-pin={pin !== undefined || undefined} style={pin !== undefined ? { left: pin } : undefined}>
            {kind && STAT_LABEL[kind] && content ? <><span className="sx-summary-label">{STAT_LABEL[kind]}</span><span className="fx-num">{content}</span></> : content}
          </div>
        );
      })}
    </>
  );
}

export function AddRow({ noun, onAdd, label, onPasteLines }: { noun: string; label: string; onAdd: (title: string) => Promise<boolean>; onPasteLines?: (lines: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = (refocus: boolean) => { setTitle(""); setOpen(false); if (refocus) requestAnimationFrame(() => button.current?.focus()); };
  if (!open) {
    return (
      <div role="gridcell" className="sx-add-row">
        <button ref={button} type="button" className="sx-add-btn" onClick={() => setOpen(true)}><Plus {...ICON_SM} aria-hidden />Add {noun}</button>
      </div>
    );
  }
  async function submit(then: "next" | "close") {
    const t = title.trim();
    if (!t) return close(then === "next");
    if (busy) return;
    setBusy(true);
    const ok = await onAdd(t);
    setBusy(false);
    if (ok) { if (then === "close") close(false); else setTitle(""); }
  }
  return (
    <div role="gridcell" className="sx-add-row">
      {/* Read-only (not disabled) while it saves, so the box keeps focus for the next title. */}
      <input className="sx-add-input" aria-label={label} placeholder={`${noun[0]!.toUpperCase()}${noun.slice(1)} title, then Enter`} autoFocus readOnly={busy} aria-busy={busy || undefined}
        value={title} maxLength={500} onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") { e.preventDefault(); void submit("next"); }
          if (e.key === "Escape") { e.preventDefault(); close(true); }
        }}
        onBlur={() => void submit("close")}
        onPaste={(e) => {
          const lines = e.clipboardData.getData("text/plain").split(/\r?\n/).map((l) => l.split("\t")[0]!.trim()).filter(Boolean);
          if (lines.length < 2 || !onPasteLines) return;
          e.preventDefault();
          setOpen(false);
          onPasteLines(lines);
        }} />
    </div>
  );
}
