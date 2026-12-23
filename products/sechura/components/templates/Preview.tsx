"use client";

import { useState } from "react";
import { BarChart3, CalendarDays, FileText, GanttChartSquare, Images, KanbanSquare, Table2 } from "lucide-react";
import type { PreviewCell, TemplatePreview } from "@/lib/templates/preview";
import type { BoardColour } from "@/lib/ui/board-look";
import type { TemplateIcon } from "@/lib/templates/look";
import { TemplateTile } from "./TemplateTile";

function Cell({ c }: { c: PreviewCell }) {
  switch (c.kind) {
    case "label": return <span className="sx-tpv-pill" data-colour={c.colour} title={c.text}>{c.text}</span>;
    case "person": return <span className="sx-tpv-face" title={c.name}>{c.initials}</span>;
    case "people": return <span className="sx-tpv-faces">{c.initials.slice(0, 3).map((x, i) => <span key={i} className="sx-tpv-face">{x}</span>)}</span>;
    case "check": return <span className="sx-tpv-check" data-on={c.on || undefined} aria-label={c.on ? "Yes" : "No"} />;
    case "rating": return <span className="sx-tpv-rating" aria-label={`${c.value} of ${c.max}`}>{"★".repeat(c.value)}<i>{"★".repeat(Math.max(0, c.max - c.value))}</i></span>;
    case "number": return <span className="sx-tpv-num">{c.text}</span>;
    case "date": case "text": return <span className="sx-tpv-text" title={c.text}>{c.text}</span>;
    case "empty": return <span className="sx-tpv-blank" />;
  }
}

export function MiniBoard({ preview, colour, icon }: { preview: TemplatePreview; colour: BoardColour; icon: TemplateIcon }) {
  const cols = preview.table.columns.slice(0, 2);
  const groups = preview.table.groups.filter((g) => g.rows.length).slice(0, 2);
  const shown = groups.length ? groups : preview.table.groups.slice(0, 2);
  return (
    <div className="sx-tpv-mini" data-colour={colour} aria-hidden="true">
      <div className="sx-tpv-win">
        <div className="sx-tpv-win-head"><TemplateTile colour={colour} icon={icon} size="sm" /><b>{preview.board.name}</b></div>
        {shown.map((g, gi) => (
          <div key={gi} className="sx-tpv-mgroup" data-colour={g.colour}>
            <span className="sx-tpv-mlabel">{g.label}</span>
            {(g.rows.length ? g.rows.slice(0, gi === 0 ? 3 : 2) : [null, null]).map((r, ri) => (
              <div key={ri} className="sx-tpv-mrow">
                <span className="sx-tpv-mtitle">{r?.title ?? ""}</span>
                {cols.map((c, ci) => <span key={ci} className="sx-tpv-mcell">{r ? <Cell c={r.cells[ci]!} /> : <span className="sx-tpv-blank" />}</span>)}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

const KIND_ICON = { table: Table2, kanban: KanbanSquare, calendar: CalendarDays, timeline: GanttChartSquare, chart: BarChart3, form: FileText, gallery: Images } as const;
type Drawable = keyof typeof KIND_ICON;

export function BoardPreview({ preview }: { preview: TemplatePreview }) {
  const main = preview.boards[0];
  const kinds = [...new Set((main?.views ?? []).map((v) => v.kind))].filter((k): k is Drawable => k in KIND_ICON && k !== "gallery");
  const tabs = kinds.length ? kinds : (["table"] as Drawable[]);
  const [tab, setTab] = useState<Drawable>(tabs[0]!);
  const nameOf = (k: Drawable) => main?.views.find((v) => v.kind === k)?.name ?? "Main table";
  return (
    <div className="sx-tpv-big">
      <div className="sx-tpv-tabs" role="tablist" aria-label="Views">
        {tabs.map((k) => {
          const Icon = KIND_ICON[k];
          return (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className="sx-tpv-tab" onClick={() => setTab(k)}>
              <Icon size={14} strokeWidth={2} aria-hidden />{nameOf(k)}
            </button>
          );
        })}
      </div>
      <div className="sx-tpv-stage" role="tabpanel" aria-label={nameOf(tab)}>
        {tab === "table" && <TablePreview preview={preview} />}
        {tab === "kanban" && preview.kanban && <KanbanPreview kanban={preview.kanban} />}
        {tab === "calendar" && preview.calendar && <CalendarPreview events={preview.calendar.events} />}
        {tab === "timeline" && preview.timeline && <TimelinePreview bars={preview.timeline.bars} />}
        {tab === "chart" && preview.chart && <ChartPreview chart={preview.chart} />}
        {tab === "form" && preview.form && <FormPreview form={preview.form} />}
      </div>
    </div>
  );
}

function TablePreview({ preview }: { preview: TemplatePreview }) {
  const { columns, groups } = preview.table;
  const template = `minmax(150px, 1.6fr) ${columns.map((c) => (c.type === "status" || c.type === "select" ? "minmax(96px, 1fr)" : "minmax(72px, 0.8fr)")).join(" ")}`;
  return (
    <div className="sx-tpv-table">
      {groups.slice(0, 4).map((g, gi) => (
        <section key={gi} className="sx-tpv-group" data-colour={g.colour}>
          <h4 className="sx-tpv-ghead">{g.label}<span>{g.count ? `${g.count} ${g.count === 1 ? "item" : "items"}` : "No items yet"}</span></h4>
          <div className="sx-tpv-grid" style={{ gridTemplateColumns: template }}>
            <span className="sx-tpv-th" title={preview.board.record || "Item"}>{preview.board.record || "Item"}</span>
            {columns.map((c) => <span key={c.key} className="sx-tpv-th" title={c.name}>{c.name}</span>)}
            {(g.rows.length ? g.rows : [null]).map((r, ri) => (
              <div key={ri} className="sx-tpv-tr">
                <span className="sx-tpv-td sx-tpv-td-title" title={r?.title}>{r?.title ?? <span className="sx-tpv-blank sx-tpv-blank-wide" />}</span>
                {columns.map((c, ci) => <span key={c.key} className="sx-tpv-td" data-type={c.type}>{r ? <Cell c={r.cells[ci]!} /> : <span className="sx-tpv-blank" />}</span>)}
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function KanbanPreview({ kanban }: { kanban: NonNullable<TemplatePreview["kanban"]> }) {
  return (
    <div className="sx-tpv-kanban">
      {kanban.columns.map((col, i) => (
        <div key={i} className="sx-tpv-kcol" data-colour={col.colour}>
          <div className="sx-tpv-khead">{col.label}<span>{col.count}</span></div>
          {col.cards.map((c, j) => (
            <div key={j} className="sx-tpv-kcard">
              <b>{c.title}</b>
              {c.cells.some((x) => x.kind !== "empty") && <span className="sx-tpv-kmeta">{c.cells.map((x, k) => <Cell key={k} c={x} />)}</span>}
            </div>
          ))}
          {!col.cards.length && <div className="sx-tpv-kcard sx-tpv-kcard-empty" />}
        </div>
      ))}
    </div>
  );
}

const DAY = 86_400_000;
function CalendarPreview({ events }: { events: Array<{ day: number; title: string; colour: string }> }) {
  const now = new Date();
  const dow = (now.getUTCDay() + 6) % 7; // Monday first
  const start = -dow - 7;
  const days = Array.from({ length: 35 }, (_, i) => start + i);
  return (
    <div className="sx-tpv-cal">
      {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <span key={d} className="sx-tpv-calh">{d}</span>)}
      {days.map((d) => {
        const date = new Date(Date.now() + d * DAY);
        const here = events.filter((e) => e.day === d);
        return (
          <div key={d} className="sx-tpv-calday" data-today={d === 0 || undefined}>
            <span className="sx-tpv-caln">{date.getUTCDate()}</span>
            {here.slice(0, 2).map((e, i) => <span key={i} className="sx-tpv-calev" data-colour={e.colour}>{e.title}</span>)}
            {here.length > 2 && <span className="sx-tpv-calmore">+{here.length - 2}</span>}
          </div>
        );
      })}
    </div>
  );
}

function TimelinePreview({ bars }: { bars: Array<{ title: string; start: number; end: number; colour: string }> }) {
  if (!bars.length) return <p className="sx-tpv-none">Bars appear here as items get dates.</p>;
  const lo = Math.min(...bars.map((b) => b.start)), hi = Math.max(...bars.map((b) => b.end + 1));
  const span = Math.max(1, hi - lo);
  return (
    <div className="sx-tpv-tl">
      {bars.map((b, i) => (
        <div key={i} className="sx-tpv-tlrow">
          <span className="sx-tpv-tltitle">{b.title}</span>
          <span className="sx-tpv-tltrack">
            <span className="sx-tpv-tlbar" data-colour={b.colour} style={{ left: `${((b.start - lo) / span) * 100}%`, width: `${Math.max(3, ((b.end + 1 - b.start) / span) * 100)}%` }} />
            {lo <= 0 && hi >= 0 && <span className="sx-tpv-tlnow" style={{ left: `${((0 - lo) / span) * 100}%` }} />}
          </span>
        </div>
      ))}
    </div>
  );
}

function ChartPreview({ chart }: { chart: NonNullable<TemplatePreview["chart"]> }) {
  const max = Math.max(1, ...chart.bars.map((b) => b.value));
  return (
    <div className="sx-tpv-chart">
      {chart.bars.map((b, i) => (
        <div key={i} className="sx-tpv-cbar">
          <span className="sx-tpv-cfill" data-colour={b.colour} style={{ height: `${Math.max(2, (b.value / max) * 100)}%` }} />
          <span className="sx-tpv-clabel">{b.label}</span>
        </div>
      ))}
    </div>
  );
}

function FormPreview({ form }: { form: NonNullable<TemplatePreview["form"]> }) {
  return (
    <div className="sx-tpv-form">
      <h4>{form.heading}</h4>
      {form.intro && <p>{form.intro}</p>}
      {form.fields.slice(0, 6).map((f, i) => <label key={i}><span>{f}</span><i /></label>)}
      <span className="sx-tpv-submit">{form.submit}</span>
    </div>
  );
}
