"use client";
import { Ear, Megaphone, MessageCircle, PhoneOff } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { meterFill } from "../console/levels";
import { paintMeter } from "@/packages/brand/react/level-meter";
import type { SoftphoneCall } from "../console/softphone/types";
import type { Monitor } from "./useMonitor";
import { clockOf, heardBy, KEY_NAMES, modeWhy, MODES, stripHeadline, type Mode } from "./supervise";
import styles from "./MonitorStrip.module.css";

const ICONS = { listen: Ear, whisper: MessageCircle, barge: Megaphone } as const;
const SEGMENTS = 24;

/**
 * Stage 5e (plan 04 Phase 4, direction A): the lead's monitor strip — fixed to the foot of Team while a session is open.
 * What the lead is doing and for how long ("Listening to Jamie · 2:31"), two slim meters (what the lead hears, and the
 * lead's own mic with who hears it), the three mode keys (the latched one pressed) and Stop listening. Notes — the
 * system's drop to listen, why a session ended — are `role="note"`; Team keeps the one `role="status"` it already has.
 */
export default function MonitorStrip({ monitor, now }: { monitor: Monitor; now: number }) {
  const { view, note, call } = monitor;
  const [busy, setBusy] = useState(false);
  if (!view && !note) return null;
  const live = view && view.state !== "ended" ? view : null;
  const agent = live?.agentNames[0] ?? monitor.active?.agentName ?? "the agent";
  const since = live?.joinedAt ? Math.floor((now - Date.parse(live.joinedAt)) / 1000) : null;
  const headline = live ? stripHeadline(live, agent) : null;
  const proven = live?.appliedMode ?? null;
  const ask = async (mode: Mode) => { setBusy(true); try { await monitor.setMode(mode); } finally { setBusy(false); } };
  return <section className={styles.strip} aria-label="Monitoring" data-monitor-strip={live ? live.state : "ended"} data-state={live ? live.state : "ended"} data-mode={live?.mode}>
    {live && <>
      <div className={styles.who}>
        <span className={styles.led} aria-hidden data-mode={live.mode} data-joining={live.state === "joining" || undefined} />
        <p className={styles.words} data-strip-words>{headline}{since !== null && live.state === "live" && <> <span className={styles.clock} data-strip-clock><span aria-hidden>·</span> <time className={styles.time} data-strip-time>{clockOf(since)}</time></span></>}</p>
      </div>
      <div className={styles.meters} role="group" aria-label="Sound on the monitored call">
        <Meter call={call} side="remote" label="Call" state={call ? "hearing" : live.state === "joining" ? "connecting" : "not here"} />
        <Meter call={call} side="local" label="You" state={call ? heardBy(proven, live.coaching) : "not here"} />
      </div>
      <div className={styles.keys} role="group" aria-label="Monitor mode">
        {MODES.map(mode => {
          const Icon = ICONS[mode], why = live.mode === mode ? null : modeWhy(mode, live.modes[mode], agent);
          return <button key={mode} type="button" className={`fx-btn fx-btn-sm ${styles.key}`} aria-pressed={live.mode === mode} data-mode={mode}
            disabled={busy || !!why || live.state === "joining"} title={why ?? undefined} aria-describedby={why ? `strip-why-${mode}` : undefined}
            onClick={() => void ask(mode)}><Icon size={15} aria-hidden />{KEY_NAMES[mode]}</button>;
        })}
        <button type="button" className={`fx-btn fx-btn-sm ${styles.stop}`} onClick={() => void monitor.stop()}><PhoneOff size={15} aria-hidden />Stop listening</button>
      </div>
      {MODES.some(mode => live.mode !== mode && modeWhy(mode, live.modes[mode], agent)) && <p className={styles.why} data-strip-why>
        {MODES.filter(mode => live.mode !== mode && modeWhy(mode, live.modes[mode], agent)).map(mode =>
          <span key={mode} id={`strip-why-${mode}`}>{modeWhy(mode, live.modes[mode], agent)}</span>)}</p>}
    </>}
    {note && <p className={styles.note} role="note" data-strip-note>{note}
      {!live && <button type="button" className="fx-btn fx-btn-sm" onClick={monitor.dismiss}>Dismiss</button>}</p>}
  </section>;
}

/** One slim meter, read off the softphone's own level taps ten times a second and painted off the main thread. */
function Meter({ call, side, label, state }: { call: SoftphoneCall | null; side: "remote" | "local"; label: string; state: string }) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    const theme = () => `${document.documentElement.getAttribute("data-theme") ?? ""}|${matchMedia("(prefers-color-scheme: dark)").matches}`;
    const paint = () => {
      const levels = call?.levels() ?? null;
      const db = levels ? levels[side] : null;
      paintMeter(target, SEGMENTS, Math.round(meterFill(db) * SEGMENTS), 0, theme());
    };
    paint();
    if (!call) return;
    const timer = setInterval(paint, 100);
    return () => clearInterval(timer);
  }, [call, side]);
  return <div className={styles.mrow} data-monitor-meter={side === "remote" ? "call" : "you"}>
    <span className={styles.mlabel}>{label}</span>
    <span className={styles.meter} style={{ "--n": SEGMENTS } as CSSProperties} aria-hidden><canvas ref={canvas} className={styles.meterFill} data-side={side} /></span>
    <span className={styles.mstate}>{state}</span>
  </div>;
}
