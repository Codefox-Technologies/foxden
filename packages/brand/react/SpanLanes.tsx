import type { ComponentProps, ReactNode } from 'react';
import { cx } from './cx';
import { NowLine } from './Now';
import { axisPercent, nowTagAlign } from './time-axis';
import { timecode } from './transcript-state';
import type { PersonHue } from './person-hues';
import { TIME_MESSAGES, type TimeMessages } from './messages/time';

/** A span is a recording interval in seconds. Hold is a texture in a second
 * identity hue, never a status stripe. Words and the accessible interval list
 * carry the same information as the marks. */
export type LaneSpan = {
  /** Interval start in seconds from the beginning of the recording. */
  from: number;
  /** Interval end in seconds from the beginning of the recording. */
  to: number;
  /** Hold intervals are hatched; omitted or plain draws an ordinary interval. */
  tone?: 'plain' | 'hold';
  /** Interval description; defaults to On hold for hold spans or the lane name. */
  label?: string;
  /** Optional identity hue overriding the interval's inherited lane hue. */
  hue?: PersonHue;
};
export type SpanLane = {
  /** Stable lane key; the lane index is used when omitted. */
  id?: string;
  /** Visible lane name and default accessible description for its intervals. */
  name: string;
  /** A quieter second line under the name, such as the person's organisation. The intervals keep the name alone as their description. */
  detail?: string;
  /** Identity hue for the lane's marks. */
  hue?: PersonHue;
  /** Second identity hue for hold hatching; otherwise chooses bronze or azure to differ from the lane. */
  holdHue?: PersonHue;
  /** Recording intervals to draw, clipped to the recording duration. */
  spans: readonly LaneSpan[];
};
/** An event on the recording's clock, marked on the ruler (a transfer, someone joining). */
export type LaneEvent = {
  /** Event time in seconds from the beginning of the recording. */
  at: number;
  /** What happened, said in the mark's tooltip and the accessible event list. */
  label: string;
};
export interface SpanLanesProps extends ComponentProps<'div'> {
  /** Recording duration in seconds; invalid or non-positive values show the empty state. */
  duration: number;
  /** Named lanes and their recording intervals, in display order. */
  lanes: readonly SpanLane[];
  /** Playhead offset in seconds; drawn only within the recording duration. */
  now?: number;
  /** Playhead tag content; defaults to the formatted playhead timecode. */
  nowLabel?: ReactNode;
  /** Accessible name of the scrollable recording-lanes region. */
  label: string;
  /** Events marked on the ruler at their recording time, each with its words; marks outside the recording are not drawn. */
  events?: readonly LaneEvent[];
  /** Content shown without lanes or a valid duration; defaults to No recorded intervals yet. */
  empty?: ReactNode;
  /** Fits the whole recording into the frame's width (a narrower name column), rather than scrolling at a fixed minimum. */
  fit?: boolean;
  /** "full" runs the time scale across the frame's whole width with each name above its lane, so it lines up with a full-width Waveform and the two draw one playhead. Implies fit. */
  scale?: 'gutter' | 'full';
  /** The time family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<TimeMessages>;
}
/** Draws recording intervals and hold textures on named lanes with an optional playhead. */
export function SpanLanes({ duration, lanes, now, nowLabel, label, events, empty, fit, scale = 'gutter', words, className, ...props }: SpanLanesProps) {
  const m = { ...TIME_MESSAGES, ...words };
  const end = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const span = { start: 0, end };
  const ticks = end ? Array.from({ length: 5 }, (_, i) => end * i / 4) : [0];
  const marked = (events ?? []).filter(event => Number.isFinite(event.at) && event.at >= 0 && event.at <= end);
  return <div {...props} className={cx('fx-span-frame', className)} role="region" aria-label={label} tabIndex={0} data-fit={fit || scale === 'full' || undefined} data-scale={scale === 'full' ? 'full' : undefined}>
    {lanes.length && end > 0 ? <div className="fx-span-lanes">
      <div className="fx-span-ruler" aria-hidden="true">{ticks.map(at => <span key={at} style={{ left: axisPercent(span, at) }}>{timecode(at)}</span>)}
        {marked.map((event, i) => <i key={`e${i}`} className="fx-span-event" title={m.eventAt(event.label, timecode(event.at))} style={{ left: axisPercent(span, event.at) }} />)}</div>
      {marked.length > 0 && <ol className="fx-sr-only" aria-label={m.rulerEvents}>{marked.map((event, i) => <li key={i}>{m.eventAt(event.label, timecode(event.at))}</li>)}</ol>}
      <ul className="fx-span-rows">
        {lanes.map((lane, i) => <li className="fx-span-row" key={lane.id ?? i} data-hue={lane.hue}>
          {lane.detail ? <span className="fx-span-name" data-detail=""><span title={lane.name}>{lane.name}</span><span className="fx-span-detail" title={lane.detail}>{lane.detail}</span></span>
            : <span className="fx-span-name" title={lane.name}>{lane.name}</span>}
          <ol className="fx-span-track" aria-label={m.laneIntervals(lane.name)}>
            {lane.spans.filter(item => Number.isFinite(item.from) && Number.isFinite(item.to) && item.to > item.from && item.to > 0 && item.from < end).map((item, j) => {
              const from = Math.max(0, item.from), to = Math.min(end, item.to);
              const said = m.interval(item.label ?? (item.tone === 'hold' ? m.onHold : lane.name), timecode(from), timecode(to));
              return <li key={j} className="fx-span-mark" data-tone={item.tone} data-hue={item.hue} data-hold-hue={lane.holdHue ?? (lane.hue === 'bronze' ? 'azure' : 'bronze')} title={said} aria-label={said} style={{ left: axisPercent(span, from), width: `${(to - from) / end * 100}%` }} />;
            })}
          </ol>
        </li>)}
      </ul>
      {now !== undefined && now >= 0 && now <= end && <div className="fx-span-playhead" aria-label={m.playhead(timecode(now))}><NowLine left={axisPercent(span, now)} label={nowLabel ?? timecode(now)} align={nowTagAlign(span, now)} /></div>}
      {lanes.some(lane => lane.spans.some(item => item.tone === 'hold')) && <p className="fx-span-hold-key">{m.holdKey}</p>}
    </div> : <p className="fx-span-empty">{empty === undefined ? m.noIntervals : empty}</p>}
  </div>;
}
