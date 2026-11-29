"use client";

import { memo, useEffect, useRef, useState } from "react";
import type { AgentToday, TodayCall } from "@/lib/agent/today";
import { shortTime } from "./CallReplay";
import { OUTCOME_LABELS } from "@/lib/outbound/outcomes";
import { zoneName as shortZoneName } from "../worklist/due-words";
import { Skeleton } from "@/packages/brand/react/Skeleton";
import styles from "./Today.module.css";

/** The strip is read on mount, after each wrap-up save, and every five minutes — never per second. */
export const TODAY_REFRESH_MS = 5 * 60_000;

/**
 * My day, from `GET /api/agent/today`. The console owns the read (it is always mounted), so the strip appearing and
 * disappearing between calls costs nothing; `refreshKey` changes after each save. A failed read keeps the last day
 * and says nothing — the strip is a reward, not a control. `undefined` until the first read answers (a skeleton holds the
 * strip's place); `null` when that read failed (no strip at all).
 */
export function useToday(refreshKey: number): AgentToday | null | undefined {
  const [day, setDay] = useState<AgentToday | null | undefined>(undefined);
  const at = useRef(0);
  useEffect(() => {
    let live = true;
    const read = async () => {
      at.current = Date.now();
      try {
        const response = await fetch("/api/agent/today", { credentials: "same-origin", cache: "no-store" });
        const next = response.ok ? await response.json() as AgentToday : null;
        if (live) setDay(last => next && Array.isArray(next.calls) ? next : last ?? null);
      } catch { if (live) setDay(last => last ?? null); /* The next read tries again. */ }
    };
    void read();
    // Every five minutes while the tab is seen; a hidden tab reads on its return if one is due.
    const timer = setInterval(() => { if (!document.hidden) void read(); }, TODAY_REFRESH_MS);
    const back = () => { if (!document.hidden && Date.now() - at.current >= TODAY_REFRESH_MS) void read(); };
    document.addEventListener("visibilitychange", back);
    return () => { live = false; clearInterval(timer); document.removeEventListener("visibilitychange", back); };
  }, [refreshKey]);
  return day;
}

function talkText(ms: number) {
  const m = Math.floor(ms / 60_000), h = Math.floor(m / 60);
  return <>{h > 0 && <>{h}<small>h</small></>}{m % 60}<small>m</small></>;
}

const OUTCOME: Record<string, string> = OUTCOME_LABELS;

/**
 * The Today strip (direction A, the reward ledger): calls taken, talk time ("—" while none of it is known), callbacks
 * cleared, and a day tape of my calls — a block per call from my join to my leave, by outcome, its holds shaded. The
 * call just filed (`fresh`) drops onto the tape and bumps the tallies once; calm display and reduced motion keep it
 * still. Re-rendered only when the day or the fresh call changes.
 */
export default memo(function TodayStrip({ day, fresh, calm }: { day: AgentToday; fresh: string | null; calm: boolean }) {
  const now = Date.now();
  const { calls, totals } = day;
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: day.zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  // The zone's own short name (SAST, BST, EST), as caller history and callbacks name it.
  const zoneName = shortZoneName(day.zone, new Date(now));
  const since = Date.parse(day.since);
  // The tape runs from the hour of the first call (at least two hours back) to now.
  const first = calls.length ? Math.min(...calls.map(c => Date.parse(c.at))) : now;
  const hour = 3_600_000, offset = since % hour;
  const start = Math.max(since, Math.floor((Math.min(first, now - 2 * hour) - offset) / hour) * hour + offset);
  const span = Math.max(1, now - start);
  const pos = (t: number) => `${Math.max(0, Math.min(100, ((t - start) / span) * 100))}%`;
  const step = Math.max(1, Math.ceil(span / hour / 5));
  const hours: number[] = [];
  for (let t = start; t <= now - hour * 0.4; t += step * hour) hours.push(t);
  const freshCall = fresh ? calls.find(c => c.interactionId === fresh) : undefined;
  const unknown = totals.talkUnknown;
  const block = (c: TodayCall) => {
    const a = Date.parse(c.at), b = c.endedAt ? Date.parse(c.endedAt) : now, len = Math.max(1, b - a);
    // Plan 03 P2: a dial nobody answered (`connected: false`) is on the tape, dotted: we called, no answer.
    const unanswered = c.connected === false;
    return <i key={c.interactionId} className={styles.block} data-o={unanswered ? "unanswered" : c.outcome ?? "none"} data-new={c.interactionId === fresh || undefined}
      style={{ left: pos(a), width: `max(4px, ${((b - a) / span) * 100}%)` }}
      title={unanswered ? `${clock.format(a)} · We called · no answer` : `${clock.format(a)} · ${c.outcome ? c.outcomeLabel || (OUTCOME[c.outcome] ?? c.outcome) : "Not filed yet"}${c.talkMs !== null ? ` · ${shortTime(c.talkMs)} talk` : ""}${c.heldMs ? ` · held ${shortTime(c.heldMs)}` : ""}`}>
      {c.holds.map(h => <b key={h.from} style={{ left: `${((Date.parse(h.from) - a) / len) * 100}%`, width: `${((Date.parse(h.to) - Date.parse(h.from)) / len) * 100}%` }} />)}
    </i>;
  };
  return <section className={styles.today} aria-label="Today" data-calm={calm || undefined}>
    <div className={styles.title}>Today<small>Since {clock.format(since)} {zoneName}</small></div>
    <div className={styles.tally} data-k="calls" data-bumped={freshCall ? "" : undefined}>
      <b>{totals.calls}</b><span>{totals.calls === 1 ? "call taken" : "calls taken"}</span>
      {freshCall && <em className={styles.bump} aria-hidden>+1</em>}
    </div>
    <div className={styles.tally} data-k="talk" data-bumped={freshCall?.talkMs != null ? "" : undefined}>
      <b>{totals.calls > 0 && unknown === totals.calls ? "—" : talkText(totals.talkMs)}</b>
      <span>talk time{unknown > 0 && unknown < totals.calls && <> · {unknown} untimed</>}</span>
      {freshCall?.talkMs != null && <em className={styles.bump} aria-hidden>+{shortTime(freshCall.talkMs)}</em>}
    </div>
    <div className={styles.tally} data-k="cleared"><b>{totals.callbacksCleared}</b><span>{totals.callbacksCleared === 1 ? "callback cleared" : "callbacks cleared"}</span></div>
    <div className={styles.daytape}>
      <div className={styles.track} role="img" aria-label={calls.length
        ? `Your calls today: ${calls.length}, from ${clock.format(Date.parse(calls[0].at))} to ${clock.format(Date.parse(calls[calls.length - 1].at))}`
        : "No calls yet today"}>
        {calls.map(block)}
        <span className={styles.now} />
      </div>
      <div className={styles.hours} aria-hidden>
        {hours.map(t => <span key={t} style={{ left: pos(t) }}>{clock.format(t)}</span>)}
        <span className={styles.nowLabel}>Now</span>
      </div>
    </div>
  </section>;
});

/** The strip's place while the day is first read: its title, three tallies and the tape, in the strip's own grid. */
export function TodaySkeleton() {
  return <div className={styles.today} aria-busy="true" data-today-loading>
    <div className={styles.title}>Today<small>Loading your day…</small></div>
    {[0, 1, 2].map(i => <div key={i} className={styles.tally} aria-hidden><Skeleton width={36} height={24} /><Skeleton width={72} height={12} /></div>)}
    <div className={styles.daytape} aria-hidden><Skeleton height={22} /><Skeleton width="100%" height={10} style={{ marginTop: 7 }} /></div>
  </div>;
}
