"use client";

import { Children, Fragment, cloneElement, isValidElement, useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type FocusEvent, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import { Person } from './Avatar';
import { Highlight } from './Highlight';
import { cx } from './cx';
import { useLocale } from './locale';
import type { PersonHue } from './person-hues';
import { currentAt, timecode } from './transcript-state';
import { useVirtualRows, virtualChildren } from './use-virtual-rows';
import { rowPosition, shouldVirtualise, type VirtualSetting } from './virtual-rows';

/** A transcript's seconds belong to the recording, never the wall clock.
 * Search uses Highlight's shared matcher. The current utterance takes the
 * leading marker; a search hit only marks the matching words. */
export type Speaker = {
  /** Stable speaker identity used to recognise consecutive utterances; otherwise uses the name. */
  id?: string;
  /** Speaker's displayed and accessible name. */
  name: string;
  /** Stored identity hue used for the speaker's avatar. */
  hue?: PersonHue;
  /** Optional role text displayed beside the speaker's name. */
  role?: string;
};
export interface UtteranceProps extends ComponentProps<'li'> {
  /** Utterance start in seconds from the beginning of the recording. */
  at: number;
  /** Identity of the person speaking this utterance. */
  speaker: Speaker;
  /** Search query highlighted within string content; defaults to an empty query. */
  highlight?: string;
  /** Marks this utterance as the current recording position. */
  current?: boolean;
  /** Hides a repeated speaker heading while keeping the speaker's accessible name. */
  continued?: boolean;
  /** Makes the timecode a button and reports the requested recording offset in seconds. */
  onSeek?: (at: number) => void;
  /** Disables seeking from this utterance's timecode button. */
  disabled?: boolean;
  /** Makes the speaker's name a button, named "Rename" and the name, that reports the speaker to rename and the button pressed, so a picker can open from it. The name still reads as the name, so the transcript stays readable as text. */
  onRenameSpeaker?: (speaker: Speaker, trigger: HTMLButtonElement) => void;
  /** The timecode button's tab order; Transcript sets it when `roving` keeps one tab stop. */
  seekTabIndex?: number;
  /** Marks and actions after the speaker's name on the speaker line: where the words came from, copy and link buttons. Drawn on a continued utterance too, on a line of its own. */
  aside?: ReactNode;
}
/** Displays a speaker's words and recording timecode with optional search highlighting and seeking. */
export function Utterance({ at, speaker, highlight = '', current, continued, onSeek, disabled, onRenameSpeaker, seekTabIndex, aside, children, className, ...props }: UtteranceProps) {
  const m = useLocale().messages.media;
  const clock = timecode(at);
  const rename = onRenameSpeaker ? m.renameSpeaker(speaker.name) : undefined;
  return <li {...props} className={cx('fx-utterance', className)} aria-current={current ? 'time' : undefined} aria-label={continued ? speaker.name : undefined} data-continued={continued || undefined}>
    {onSeek ? <button type="button" className="fx-utterance-time" disabled={disabled} tabIndex={seekTabIndex} onClick={() => onSeek(at)} aria-label={m.seekTo(clock, speaker.name)}>{clock}</button> : <span className="fx-utterance-time">{clock}</span>}
    <div className="fx-utterance-content">
      {(!continued || aside != null) && <div className="fx-utterance-speaker">{!continued && <><Person name={speaker.name} hue={speaker.hue} size="sm">{onRenameSpeaker ? <button type="button" className="fx-utterance-rename" aria-label={rename} title={rename} onClick={event => onRenameSpeaker(speaker, event.currentTarget)}>{speaker.name}</button> : undefined}</Person>{speaker.role && <span>{speaker.role}</span>}</>}{aside != null && <div className="fx-utterance-aside">{aside}</div>}</div>}
      <div className="fx-utterance-text">{typeof children === 'string' ? <Highlight text={children} query={highlight} /> : children}</div>
    </div>
  </li>;
}
/** A stretch with no speech placed among the utterances where it happened: a hold, a paused recording, someone
 * joining. It is never the current utterance and breaks a speaker's run. Not drawn in a windowed (`virtual`) transcript. */
export function TranscriptNote({ className, ...props }: ComponentProps<'li'>) {
  return <li {...props} className={cx('fx-transcript-note', className)} />;
}
export interface TranscriptProps extends ComponentProps<'ol'> {
  /** Controlled playback offset in seconds used to identify the current utterance. */
  current?: number;
  /** Initial uncontrolled playback offset in seconds; defaults to -1 so no utterance is current. */
  defaultCurrent?: number;
  /** Reports a requested recording offset in seconds when an utterance is activated. */
  onSeek?: (at: number) => void;
  /** Default search query passed to child utterances that do not supply their own. */
  highlight?: string;
  /** Default disabled state for child timecode seek buttons. */
  disabled?: boolean;
  /** Content shown without Utterance children; defaults to No transcript yet. */
  empty?: ReactNode;
  /** Draws only the utterances near the viewport once there are more than 200, or more than the number given; each drawn utterance still states its position in the whole transcript. Omitted draws every utterance. */
  virtual?: VirtualSetting;
  /** Scrolls the current utterance into view whenever it changes (not on the first paint), as playback or a seek moves it; how a windowed transcript reaches an utterance that is not drawn. Defaults to false. */
  follow?: boolean;
  /** Default rename handler for child utterances that do not supply their own: each speaker's name becomes a button that reports them. */
  onRenameSpeaker?: (speaker: Speaker, trigger: HTMLButtonElement) => void;
  /** One tab stop for the timecode buttons (the current utterance's, else the last one focused): arrows, Home and End move between them. Not in a windowed transcript. Defaults to false. */
  roving?: boolean;
}
function rowsIn(children: ReactNode): ReactElement[] {
  return Children.toArray(children).flatMap(child => {
    if (!isValidElement(child)) return [];
    if (child.type === Fragment) return rowsIn((child.props as { children?: ReactNode }).children);
    return child.type === Utterance || child.type === TranscriptNote ? [child] : [];
  });
}
const isUtterance = (row: ReactElement): row is ReactElement<UtteranceProps> => row.type === Utterance;
/** Groups consecutive speakers and tracks the current utterance on a recording's clock. */
export function Transcript({ current, defaultCurrent = -1, onSeek, highlight, disabled, empty, virtual, follow = false, onRenameSpeaker, roving = false, children, className, ref, style, onKeyDown, onFocus, ...props }: TranscriptProps) {
  const m = useLocale().messages.media;
  const [local, setLocal] = useState(defaultCurrent);
  const all = useMemo(() => rowsIn(children), [children]);
  const utterances = useMemo(() => all.filter(isUtterance), [all]);
  const [focused, setFocused] = useState(-1);
  const active = currentAt(utterances.map(item => item.props), current ?? local);
  const seek = (at: number) => { if (current === undefined) setLocal(at); onSeek?.(at); };
  // An hour of a meeting is over a thousand utterances; past the threshold only the window is drawn.
  const keyOf = useCallback((index: number) => utterances[index]!.key ?? index, [utterances]);
  const rows = useVirtualRows({ count: utterances.length, enabled: shouldVirtualise(utterances.length, virtual), estimate: 80, keyOf });
  // Following answers a change of position, never the first paint: a page does not scroll itself on load.
  const { scrollToIndex } = rows;
  const followed = useRef(active);
  useEffect(() => {
    if (followed.current === active) return;
    followed.current = active;
    if (follow && active >= 0) scrollToIndex(active, 'nearest');
  }, [follow, active, scrollToIndex]);
  // With roving, one timecode button is in the tab order: the current utterance's, else the last one focused.
  const stop = roving && !rows.enabled ? (active >= 0 ? active : Math.max(0, Math.min(focused, utterances.length - 1))) : -1;
  const row = (index: number, previous: ReactElement<UtteranceProps> | null | undefined = utterances[index - 1]) => {
    const item = utterances[index]!;
    const speaker = item.props.speaker, before = previous?.props.speaker;
    return cloneElement(item, { key: item.key ?? index, current: index === active, continued: before != null && (before.id ?? before.name) === (speaker.id ?? speaker.name), onSeek: item.props.onSeek ?? seek, disabled: item.props.disabled ?? disabled, highlight: item.props.highlight ?? highlight, onRenameSpeaker: item.props.onRenameSpeaker ?? onRenameSpeaker, ...(rows.enabled ? rowPosition(index, utterances.length) : {}), ...(stop >= 0 ? { seekTabIndex: index === stop ? 0 : -1 } : {}) });
  };
  // In order, notes among the utterances; a note breaks a speaker's run.
  const ordered = () => { let u = 0; return all.map((item, i) => {
    if (!isUtterance(item)) return cloneElement(item, { key: item.key ?? `n${i}` });
    const previous = i > 0 && isUtterance(all[i - 1]!) ? all[i - 1] as ReactElement<UtteranceProps> : null;
    return row(u++, previous);
  }); };
  const buttons = (list: HTMLOListElement) => [...list.querySelectorAll<HTMLButtonElement>(':scope > .fx-utterance > button.fx-utterance-time')];
  const rove = roving && !rows.enabled ? {
    onFocus: (event: FocusEvent<HTMLOListElement>) => { onFocus?.(event); const at = buttons(event.currentTarget).indexOf(event.target as unknown as HTMLButtonElement); if (at >= 0) setFocused(at); },
    onKeyDown: (event: KeyboardEvent<HTMLOListElement>) => {
      onKeyDown?.(event);
      const list = buttons(event.currentTarget), at = list.indexOf(event.target as unknown as HTMLButtonElement);
      if (event.defaultPrevented || at < 0) return;
      const to = event.key === 'ArrowDown' ? at + 1 : event.key === 'ArrowUp' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1 : null;
      if (to === null || to < 0 || to >= list.length) return;
      event.preventDefault();
      setFocused(to);
      list[to]!.focus();
    },
  } : { onFocus, onKeyDown };
  return <ol {...props} {...rove} ref={node => { rows.container(node); if (typeof ref === 'function') return ref(node); if (ref) ref.current = node; }} style={rows.style ? { ...style, ...rows.style } : style} className={cx('fx-transcript', className)}>
    {rows.enabled ? virtualChildren(rows.plan, 'li', index => row(index)) : ordered()}
    {!utterances.length && <li className="fx-transcript-empty">{empty === undefined ? m.noTranscript : empty}</li>}
  </ol>;
}
