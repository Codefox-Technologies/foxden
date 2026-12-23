import { formatMoney } from "@/components/fields/format";
import { ColourChip } from "@/components/fields/ColourDot";
import { TableFrame } from "./TableFrame";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Person } from "@/packages/brand/react/Avatar";
import type { NumberUnit, WidgetResult } from "@/lib/dashboards/types";
import { shortDate } from "@codefox/shared/format/index.ts";

/** Every mark is labelled in text with its value. A group without its own colour is drawn in the accent. */
const shortDay = (s: string) => shortDate(`${s}T00:00:00Z`, { timeZone: "UTC" });
const nf = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 });
const pctOf = (part: number, total: number) => (total ? Math.round((part / total) * 100) : 0);
/** Columns read best for a handful of groups; past this, rows of bars. */
const COLUMNS_MAX = 8;

function Empty() {
  return <EmptyState bare headingLevel={3} title="No records to show" hint="Nothing on this widget's boards matches what it counts." />;
}

type Series = Array<{ key: string | null; label: string; value: number; colour?: string }>;

/** Money is in minor units; a chart's marks show whole pounds and the hover shows pennies. */
/** `tight`: over a column no wider than a few letters, where an amount in full runs into its neighbours. */
interface Figures { short: (v: number) => string; tight: (v: number) => string; exact: (v: number) => string }
function figuresFor(unit: NumberUnit | undefined): Figures {
  if (unit?.currency) {
    try {
      const digits = new Intl.NumberFormat("en-GB", { style: "currency", currency: unit.currency }).resolvedOptions().maximumFractionDigits ?? 2;
      const whole = new Intl.NumberFormat("en-GB", { style: "currency", currency: unit.currency, minimumFractionDigits: 0, maximumFractionDigits: 0 });
      const round = new Intl.NumberFormat("en-GB", { style: "currency", currency: unit.currency, notation: "compact", maximumSignificantDigits: 3 });
      return { short: (v) => whole.format(v / 10 ** digits), tight: (v) => round.format(v / 10 ** digits), exact: (v) => formatMoney(v, unit.currency!) };
    } catch { /* an unknown currency code: plain figures */ }
  }
  const plain = (v: number) => `${nf.format(v)}${unit?.percent ? "%" : ""}`;
  return { short: plain, tight: plain, exact: plain };
}

function Battery({ series, total, fig }: { series: Series; total: number; fig: Figures }) {
  return (
    <div className="db-battery-wrap">
      <div className="db-battery" role="img" aria-label={series.map((s) => `${s.label} ${pctOf(s.value, total)}%`).join(", ")}>
        {series.filter((s) => s.value > 0).map((s) => (
          <span key={s.key ?? "none"} className="db-battery-part" data-colour={s.colour} style={{ flexGrow: s.value }} title={`${s.label}: ${fig.exact(s.value)} (${pctOf(s.value, total)}%)`} />
        ))}
      </div>
      <ul className="db-legend">
        {series.map((s) => (
          <li key={s.key ?? "none"} title={`${s.label}: ${fig.exact(s.value)}`}>
            <span className="db-legend-dot" data-colour={s.colour} aria-hidden />
            <span className="db-legend-label">{s.label}</span>
            <span className="db-legend-value">{fig.short(s.value)}</span>
            <span className="db-legend-pct">{pctOf(s.value, total)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Columns({ series, fig }: { series: Series; fig: Figures }) {
  const max = Math.max(...series.map((s) => s.value), 0) || 1;
  return (
    <ul className="db-columns" data-many={series.length > 4 || undefined} style={{ ["--db-cols" as string]: series.length }}>
      {series.map((s) => (
        <li key={s.key ?? "none"} title={`${s.label}: ${fig.exact(s.value)}`}>
          <span className="db-column-track">
            <span className="db-column-value">{fig.tight(s.value)}</span>
            <span className="db-column" data-colour={s.colour} style={{ ["--db-share" as string]: Math.max(s.value / max, s.value ? 0.02 : 0) }} />
          </span>
          <span className="db-column-label">{s.label}</span>
        </li>
      ))}
    </ul>
  );
}

export function WidgetBody({ result }: { result: WidgetResult }) {
  switch (result.kind) {
    case "error":
      return <p className="db-error" role="status">{result.message}</p>;
    case "number": {
      const v = result.value;
      const text = v === null ? "–" : result.unit?.currency ? formatMoney(v, result.unit.currency) : `${nf.format(v)}${result.unit?.percent ? "%" : ""}`;
      return (
        <div className="db-number">
          <p className="db-number-value" data-long={text.length > 9 || undefined}>{text}</p>
          <p className="db-number-sub">{result.count === 1 ? "1 record" : `${nf.format(result.count)} records`}</p>
        </div>
      );
    }
    case "progress": {
      if (!result.total) return <Empty />;
      const pct = result.share === null ? null : Math.round(result.share * 100);
      return (
        <div className="db-progress">
          <p className="db-number-value">{pct === null ? "–" : `${pct}%`}</p>
          <div className="db-battery db-meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? 0} aria-label="Share done">
            <span className="db-battery-part" data-colour="moss" style={{ flexGrow: result.done }} />
            <span className="db-battery-part db-battery-rest" style={{ flexGrow: Math.max(result.total - result.done, 0) }} />
          </div>
          <p className="db-number-sub">{nf.format(result.done)} of {nf.format(result.total)} done</p>
        </div>
      );
    }
    case "chart": {
      if (!result.series.length) return <Empty />;
      const fig = figuresFor(result.unit);
      if (result.chart === "line") return <LineChart series={result.series} fig={fig} />;
      const total = result.series.reduce((a, s) => a + s.value, 0);
      if (result.chart === "pie") return total > 0 ? <Battery series={result.series} total={total} fig={fig} /> : <Empty />;
      if (result.series.length <= COLUMNS_MAX) return <Columns series={result.series} fig={fig} />;
      const max = Math.max(...result.series.map((s) => s.value), 0) || 1;
      return (
        <ul className="db-bars">
          {result.series.map((s) => (
            <li key={s.key ?? "none"} title={`${s.label}: ${fig.exact(s.value)}`}>
              <span className="db-bar-label">{s.label}</span>
              <span className="db-bar-track"><span className="db-bar" data-colour={s.colour} style={{ width: `${Math.max((s.value / max) * 100, s.value ? 1 : 0)}%` }} /></span>
              <span className="db-bar-value">{fig.short(s.value)}</span>
            </li>
          ))}
        </ul>
      );
    }
    case "workload": {
      if (!result.rows.length) return <Empty />;
      const max = Math.max(...result.rows.map((r) => Math.max(r.assigned, r.available)), 0) || 1;
      // Load as colour: comfortable (moss), nearly full (sand), over (rose).
      const tone = (r: { assigned: number; available: number; over: boolean }) => (r.over ? "rose" : r.available && r.assigned / r.available >= 0.85 ? "sand" : "moss");
      return (
        <ul className="db-bars db-load" aria-label={`Assigned hours against capacity, ${result.from} to ${result.to}`}>
          {result.rows.map((r) => (
            <li key={r.principalId} title={`${r.name}: ${nf.format(r.assigned)} h assigned of ${nf.format(r.available)} h available (${r.count === 1 ? "1 record" : `${nf.format(r.count)} records`})`}>
              <span className="db-bar-label">{r.name}</span>
              <span className="db-bar-track">
                <span className="db-bar" data-colour={tone(r)} style={{ width: `${(r.assigned / max) * 100}%` }} />
                {r.available > 0 && <span className="db-bar-cap" style={{ left: `${(r.available / max) * 100}%` }} aria-hidden />}
              </span>
              <span className="db-bar-value" data-over={r.over || undefined}>{nf.format(r.assigned)} / {nf.format(r.available)} h{r.over ? <span className="fx-sr-only"> (over capacity)</span> : null}</span>
            </li>
          ))}
        </ul>
      );
    }
    case "table":
      if (!result.rows.length) return <Empty />;
      return (
        <TableFrame>
          <table className="db-table">
            <thead><tr><th scope="col">Title</th>{result.columns.map((c) => <th key={c.key} scope="col">{c.label}</th>)}</tr></thead>
            <tbody>
              {result.rows.map((r) => (
                <tr key={r.id}>
                  <td title={r.title}><a href={`/records/${r.id}`}>{r.title}</a></td>
                  {result.columns.map((c) => <td key={c.key} className={c.key === "number" ? "db-cell-id" : r.tones?.[c.key] ? "db-cell-fill" : undefined}>
                    {r.tones?.[c.key] ? <ColourChip colour={r.tones[c.key]} label={r.cells[c.key]!} />
                      : r.faces?.[c.key] ? <span className="db-faces">{r.faces[c.key]!.map((name, i) => <Person key={i} name={name} size="xs" />)}</span>
                      : r.cells[c.key]}
                  </td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </TableFrame>
      );
    case "timeline":
      return result.items.length ? <Timeline items={result.items} /> : <Empty />;
  }
}

function LineChart({ series, fig }: { series: Array<{ key: string | null; label: string; value: number }>; fig: Figures }) {
  const pts = series.filter((s) => s.key !== null);
  if (!pts.length) return <Empty />;
  const W = 320, H = 120, P = 8;
  const max = Math.max(...pts.map((p) => p.value), 0) || 1;
  const x = (i: number) => (pts.length === 1 ? W / 2 : P + (i * (W - 2 * P)) / (pts.length - 1));
  const y = (v: number) => H - P - (v / max) * (H - 2 * P);
  const line = pts.map((p, i) => `${x(i)},${y(p.value)}`).join(" ");
  return (
    <figure className="db-line">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`From ${pts[0]!.label} to ${pts[pts.length - 1]!.label}, highest ${fig.exact(max)}`}>
        <line x1={P} x2={W - P} y1={H - P} y2={H - P} className="db-axis" />
        <polygon points={`${x(0)},${H - P} ${line} ${x(pts.length - 1)},${H - P}`} className="db-line-area" />
        <polyline points={line} className="db-line-path" />
        {pts.map((p, i) => (
          <circle key={p.key} cx={x(i)} cy={y(p.value)} r={4.5} className="db-line-dot"><title>{`${p.label}: ${fig.exact(p.value)}`}</title></circle>
        ))}
      </svg>
      <figcaption className="db-number-sub">{pts[0]!.label} – {pts[pts.length - 1]!.label} · peak {fig.short(max)}</figcaption>
    </figure>
  );
}

/** The fewest days a timeline widget's window covers. */
const MIN_TIMELINE_DAYS = 14;

function Timeline({ items }: { items: Array<{ id: string; displayId: string; title: string; start: string; end: string }> }) {
  const day = (s: string) => Date.parse(`${s}T00:00:00Z`) / 86_400_000;
  const first = Math.min(...items.map((i) => day(i.start)));
  const last = Math.max(...items.map((i) => day(i.end))) + 1;
  // The window is at least a fortnight, so items all on one day show as short bars rather than each filling the
  // track.
  const pad = Math.max(0, MIN_TIMELINE_DAYS - (last - first)) / 2;
  const lo = first - Math.floor(pad), hi = last + Math.ceil(pad);
  const span = hi - lo;
  // By the day, so the server's render and the browser's agree.
  const now = Math.floor(Date.now() / 86_400_000) + 0.5;
  const today = now >= lo && now <= hi ? ((now - lo) / span) * 100 : null;
  return (
    <ul className="db-timeline" style={today === null ? undefined : { ["--db-today" as string]: `${today}%` }} data-today={today !== null || undefined}>
      {items.map((i) => (
        <li key={i.id} title={`${i.title}: ${i.start}${i.end !== i.start ? ` – ${i.end}` : ""}`}>
          <a className="db-bar-label" href={`/records/${i.id}`}>{i.title}</a>
          <span className="db-bar-track">
            <span className="db-bar" style={{ marginLeft: `${((day(i.start) - lo) / span) * 100}%`, width: `${Math.max(((day(i.end) + 1 - day(i.start)) / span) * 100, 1.5)}%` }} />
          </span>
          <span className="db-bar-value">{shortDay(i.start)}</span>
        </li>
      ))}
    </ul>
  );
}
