"use client";

import { memo, useEffect, useRef, useState } from "react";
import { ExternalLink, EyeOff, Inbox, Play, Square } from "lucide-react";
import type { CallerHistoryRow } from "@/lib/calls/caller-history";
import { callerHref } from "../calls/caller-links";
import { bothEars } from "../calls/recording-audio";
import { agentsLabel } from "../calls/recording-marks";
import { countWords, dateWords, lastLine, lookupWords, outcomeWords, whenWords, workWords, type OfferCallerHistory } from "./caller-summary";
import { Skeleton } from "@/packages/brand/react/Skeleton";
import { Chip } from "@/packages/brand/react/controls";
import { ToggleButton } from "@/packages/brand/react/Toggle";
import styles from "./CallerHistory.module.css";

export type LoadHistory = (interactionId: string) => Promise<OfferCallerHistory>;

/**
 * One read per call per page: the offer's read is the call's, StrictMode's second mount included. A failed read is dropped so
 * the next showing may try again. Bounded: a shift sees many calls.
 */
const reads = new Map<string, Promise<OfferCallerHistory | null>>();
const settled = new Map<string, OfferCallerHistory | null>();
function read(id: string, load: LoadHistory) {
  let pending = reads.get(id);
  if (!pending) {
    pending = load(id).catch(() => null).then(h => {
      settled.set(id, h);
      if (!h) reads.delete(id);
      for (const old of settled.keys()) { if (settled.size <= 20) break; settled.delete(old); reads.delete(old); }
      return h;
    });
    reads.set(id, pending);
  }
  return pending;
}

type State = { id: string; done: boolean; h: OfferCallerHistory | null };
const known = (id: string): State => ({ id, done: settled.has(id), h: settled.get(id) ?? null });

function useCallerHistory(id: string, load: LoadHistory): State {
  const [state, setState] = useState<State>(() => known(id));
  useEffect(() => {
    let live = true;
    void read(id, load).then(h => { if (live) setState({ id, done: true, h }); });
    return () => { live = false; };
    // One read per call: a new `load` closure from the parent's render is not a new call.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  return state.id === id ? state : known(id);
}

/** Memoised on the call: the 1 s offer poll re-renders the band, never this. */
export const OfferHistory = memo(function OfferHistory({ interactionId, load }: { interactionId: string; load: LoadHistory; calm: boolean }) {
  const { done, h } = useCallerHistory(interactionId, load);
  if (!done || !h) return <div className={styles.offer} role="group" aria-label="Earlier calls with this number" aria-busy={!done || undefined}>
    {done ? <p className={styles.quiet}>Earlier calls couldn’t be read</p>
      : <><p className={styles.srOnly}>Looking up this caller…</p><Skeleton height={18} /><Skeleton width="60%" height={14} /></>}</div>;
  const now = Date.now(), why = lookupWords(h), count = countWords(h, now), work = workWords(h), last = h.recent[0];
  return <div className={styles.offer} role="group" aria-label="Earlier calls with this number">
    {h.lookup === "ok" ? <p className={styles.count}>{count ?? why}</p> : <p className={styles.why}><EyeOff size={15} aria-hidden />{why}</p>}
    {(last || work) && <div className={styles.lastRow}>
      {last && <p className={styles.last}><b>Last call:</b> {lastLine(last, now, h.zone).map((part, i) => <span key={i} className={i === 0 ? styles.when : part.startsWith("“") ? styles.note : undefined}>{i ? " · " : ""}{part}</span>)}</p>}
      {work && <Chip tone="warning" className={styles.work} icon={<Inbox size={14} />}>{work}</Chip>}
    </div>}
  </div>;
}, (a, b) => a.interactionId === b.interactionId && a.calm === b.calm);

function OutcomeChip({ row }: { row: CallerHistoryRow }) {
  const words = outcomeWords(row);
  if (!words) return <span className={styles.none}>No outcome</span>;
  const tone = row.contact === "live" ? "info" : row.outcome === "resolved" ? "success" : row.outcome === "follow_up" || row.contact !== "answered" ? "warning" : "quiet";
  return <Chip tone={tone}>{words}</Chip>;
}

function PlayKey({ segmentId, when }: { segmentId: string; when: string }) {
  const [playing, setPlaying] = useState(false);
  const audio = useRef<HTMLAudioElement | null>(null);
  const mix = useRef<AudioContext | null>(null);
  useEffect(() => () => { audio.current?.pause(); audio.current = null; void mix.current?.close().catch(() => {}); }, []);
  const toggle = () => {
    if (playing) { audio.current?.pause(); setPlaying(false); return; }
    if (!audio.current) {
      audio.current = new Audio(`/api/recordings/${encodeURIComponent(segmentId)}/audio`);
      try { mix.current = bothEars(audio.current); } catch { /* plays as is */ }
    }
    const a = audio.current;
    a.onended = () => setPlaying(false);
    setPlaying(true);
    void a.play().catch(() => setPlaying(false));
  };
  return <ToggleButton size="xs" className={styles.play} pressed={playing} onClick={toggle}
    aria-label={`${playing ? "Stop" : "Play"} the call of ${when}`} icon={playing ? <Square size={12} aria-hidden /> : <Play size={12} aria-hidden />} />;
}

/** The play key shows only where this viewer may play the recording (`playable`). The same read as the offer's. */
export const CallContext = memo(function CallContext({ interactionId, load }: { interactionId: string; load: LoadHistory }) {
  const { done, h } = useCallerHistory(interactionId, load);
  const now = Date.now();
  const say = !done ? "Looking up this caller…" : !h ? "Earlier calls couldn’t be read" : lookupWords(h) ?? countWords(h, now);
  return <section className={styles.context} aria-label="Call context">
    <div className={styles.contextHead}>
      <h3>Earlier calls with this number</h3>
      {say && <span className={styles.contextSay}>{say}</span>}
      {h?.lookup === "ok" && <a className={styles.open} href={callerHref(interactionId)} target="cape-caller">All calls with this number<ExternalLink size={13} aria-hidden /></a>}
    </div>
    {h && h.recent.length > 0 && <ul className={styles.rows}>{h.recent.map(row => <li key={row.interactionId} className={styles.row}>
      <i className={styles.mark} data-kind={row.contact} aria-hidden />
      <span className={styles.date} title={whenWords(row.startedAt, now, h.zone)}>{dateWords(row.startedAt, now, h.zone)}</span>
      <span className={styles.who}><span className={styles.line}>{row.direction === "outbound" ? "We called · " : ""}{row.lineLabel || "Unlabelled number"}</span>
        <span className={styles.agent}>{row.agentNames.length ? agentsLabel(row.agentNames) : "Nobody answered"}</span></span>
      <span className={styles.outcome}><OutcomeChip row={row} /></span>
      <span className={styles.rowNote}>{row.note ? `“${row.note}”` : ""}</span>
      {row.recording?.playable && row.recording.segmentId && row.recording.importState === "imported"
        ? <PlayKey segmentId={row.recording.segmentId} when={whenWords(row.startedAt, now, h.zone)} /> : <span className={styles.play} aria-hidden />}
    </li>)}</ul>}
  </section>;
}, (a, b) => a.interactionId === b.interactionId);
