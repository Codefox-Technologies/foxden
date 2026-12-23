"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { cx } from "./cx";
import { Icon } from "./icons";
import { useLocale } from "./locale";
import { NowTag } from "./Now";
import { axisFraction, axisPercent, axisTicks, nowTagAlign, type AxisSpan } from "./time-axis";

/**
 * For a recording use SpanLanes: its clock is seconds from zero. Whether a job is behind is the product's to say
 * (`late`): a fill short of today is often fine, so only a job past its end and not finished is late by itself.
 * Nothing here reads the clock.
 */
export interface JobTimelineJob {
  /** Stable row key. */
  id: string;
  /** The job's name, and the row's heading. */
  name: string;
  /** A quieter second line: what the job is, or who it is for. */
  detail?: ReactNode;
  /** The job's own page. */
  href?: string;
  /** The first day, as an ISO date ("2026-12-14"). The bar needs both dates. */
  start?: string | null;
  /** The last day, as an ISO date, drawn to its end. */
  end?: string | null;
  /** The share of the work done, from 0 to 1. */
  done?: number;
  /** The job is behind; defaults to true once its last day has passed with work left. */
  late?: boolean;
  /** One line on where it stands ("Waiting on the page texts"). */
  note?: ReactNode;
}

export interface JobTimelineProps {
  /** The table's accessible name ("Jobs"). */
  label: string;
  /** Today, as an ISO date. */
  today: string;
  /** The jobs, in display order. */
  jobs: readonly JobTimelineJob[];
  /** Additional classes on the frame. */
  className?: string;
}

const DAY = 86_400_000;
/** The start of an ISO day in epoch milliseconds, or null for no date or one that cannot be read. */
const dayOf = (iso?: string | null) => {
  const at = iso ? Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) : NaN;
  return Number.isFinite(at) ? at : null;
};

/** A table of jobs with their bars on one shared time axis, each filled by its work done, late ones with their gap to today. */
export function JobTimeline({ label, today, jobs, className }: JobTimelineProps) {
  const { locale, messages } = useLocale();
  const m = messages.time;
  // Today is a day, so its line stands at noon: a job that ends today is not late yet.
  const now = (dayOf(today) ?? 0) + DAY / 2;
  const rows = jobs.map((job) => {
    const start = dayOf(job.start);
    const last = dayOf(job.end);
    const bar = start != null && last != null && last >= start ? { start, end: last + DAY } : null;
    const done = Math.min(1, Math.max(0, job.done ?? 0));
    const late = done < 1 && (job.late ?? (last != null && last + DAY <= now));
    return { job, start, last, bar, done, late, doneTo: bar ? bar.start + done * (bar.end - bar.start) : 0 };
  });
  if (rows.length === 0) return null;
  const bars = rows.flatMap((row) => row.bar ?? []);
  const first = Math.min(now - 14 * DAY, ...bars.map((bar) => bar.start));
  const final = Math.max(now + 14 * DAY, ...bars.map((bar) => bar.end));
  const air = (final - first) * 0.02;
  const span: AxisSpan = { start: first - air, end: final + air };
  // Months, and the Mondays between them while the whole span is short enough to read them.
  const ticks = axisTicks(span, { locale }).filter((tick) => (tick.major || span.end - span.start < 70 * DAY) && axisFraction(span, tick.at) < 0.95);
  const every = Math.ceil(ticks.length / 8);
  const narrow = Math.ceil(ticks.length / 4);
  const width = (from: number, to: number) => `${Math.max(0, axisFraction(span, to) - axisFraction(span, from)) * 100}%`;
  const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" });
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });

  return (
    <div className={cx("fx-jobs-frame", className)}>
      <div className="fx-jobs">
        <div className="fx-jobs-axis" aria-hidden="true">
          {ticks.map((tick, i) => i % every === 0 && <span key={tick.at} className="fx-jobs-tick" data-wide={i % narrow !== 0 || undefined} data-edge={axisFraction(span, tick.at) > 0.85 || undefined} style={{ insetInlineStart: axisPercent(span, tick.at) }}>{tick.label}</span>)}
        </div>
        <div className="fx-jobs-axis fx-jobs-today" aria-hidden="true">
          <span className="fx-jobs-line" data-align={nowTagAlign(span, now)} style={{ insetInlineStart: axisPercent(span, now) }}><NowTag>{m.today}</NowTag></span>
        </div>
        {/* The rows are grids, which drops a table's own roles, so they are written out. */}
        <table role="table" aria-label={label}>
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" scope="col">{m.job}</th>
              <th role="columnheader" scope="col"><span className="fx-sr-only">{m.when}</span></th>
              <th role="columnheader" scope="col">{m.doneBy}</th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {rows.map(({ job, start, last, bar, done, late, doneTo }) => {
              const missing = start == null && last == null ? m.noDates : last == null ? m.noEndDate : start == null ? m.noStartDate : null;
              const said = bar && m.jobBar(day.format(bar.start), day.format(bar.end - DAY), percent.format(done));
              return (
                <tr role="row" key={job.id}>
                  <th role="rowheader" scope="row" className="fx-jobs-name">
                    {job.href ? <Link href={job.href} className="fx-jobs-link">{job.name}</Link> : <span>{job.name}</span>}
                    {job.detail != null && <span className="fx-jobs-detail">{job.detail}</span>}
                  </th>
                  <td role="cell" className="fx-jobs-when" title={said ?? undefined}>
                    {bar && (
                      <span aria-hidden="true">
                        <i className="fx-jobs-bar" style={{ insetInlineStart: axisPercent(span, bar.start), inlineSize: width(bar.start, bar.end) }} />
                        {done > 0 && <i className="fx-jobs-done" data-whole={done === 1 || undefined} style={{ insetInlineStart: axisPercent(span, bar.start), inlineSize: width(bar.start, doneTo) }} />}
                        {late && doneTo < now && <i className="fx-jobs-gap" style={{ insetInlineStart: axisPercent(span, doneTo), inlineSize: width(doneTo, now) }}><b>{m.late}</b></i>}
                      </span>
                    )}
                    <span className="fx-sr-only">{said ?? missing ?? m.noDates}</span>
                  </td>
                  <td role="cell" className="fx-jobs-by">
                    {last != null && <span className="fx-jobs-date">{day.format(last)}</span>}
                    {late && <span className="fx-jobs-late"><Icon name="alert" size={14} />{m.late}</span>}
                    {done === 1 && <span className="fx-jobs-state"><Icon name="check" size={14} />{m.jobDone}</span>}
                    {missing && <span className="fx-jobs-state">{missing}</span>}
                    {job.note != null && <span className="fx-jobs-note">{job.note}</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
