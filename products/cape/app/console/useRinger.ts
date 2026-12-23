"use client";

import { useEffect, useRef, useState } from "react";
import type { ConsoleAudio } from "./audio";
import { RING_PERIOD_S, createRingSchedule, incomingTone, nextTapeStep, ringBurst, ringOn, ringTone, rippleAt, tapeStop } from "./ring";

/** The tone is scheduled this far ahead of the context's clock, so its first sample is never late. */
const LEAD_S = 0.03;
const RESUME_WAIT_MS = 250;
/** The ring tape's speed: one 3 s cycle is this many px wide (`--ring-period` in Softphone.module.css). */
const TAPE_PX_PER_S = 60;

export type RingSound = "ringback" | "incoming";
const tones = { ringback: new WeakMap<BaseAudioContext, AudioBuffer>(), incoming: new WeakMap<BaseAudioContext, AudioBuffer>() };
function toneFor(context: AudioContext, sound: RingSound): AudioBuffer {
  let buffer = tones[sound].get(context);
  if (!buffer) {
    const samples = sound === "incoming" ? incomingTone(8000) : ringTone(8000);
    buffer = context.createBuffer(1, samples.length, 8000);
    buffer.copyToChannel(samples, 0);
    tones[sound].set(context, buffer);
  }
  return buffer;
}

/**
 * The headset ring and the screen's ring on one clock: the AudioContext's, less its output latency, so the screen shows what the
 * agent hears. The motion steps at the cadence's edges and `TAPE_STOPS`, never a running animation (too costly on a slow
 * machine). Without a running context the screen rings on the page's clock and `audible` stays false; the tone joins, in step,
 * when the context runs. `tone: false` rings the screen only, for a ring the agent already hears in the call's own audio.
 */
export function useRinger({ ringing, audio, quiet, tone = true, sound = "ringback" }: { ringing: boolean; audio: () => ConsoleAudio | null | undefined; quiet: boolean;
  tone?: boolean; sound?: RingSound }): { audible: boolean; soundOff: boolean } {
  const [audible, setAudible] = useState(false);
  const [soundOff, setSoundOff] = useState(false);
  const latest = useRef({ audio, quiet, tone, sound });
  latest.current = { audio, quiet, tone, sound };
  const hush = useRef<(() => void) | null>(null);
  useEffect(() => { if (!tone) hush.current?.(); }, [tone]);

  useEffect(() => {
    if (!ringing) return;
    let stopped = false, started = false, source: AudioBufferSourceNode | null = null, listening: AudioContext | null = null;
    let stepTimer: ReturnType<typeof setTimeout> | undefined;
    let clock = () => 0;
    // Every element given a `data-ring`, so the end of the ring clears it even where React has since dropped `data-ringer`.
    const touched = new Set<HTMLElement>(), moved = new Set<HTMLElement>();
    const rest = () => { for (const el of moved) { el.style.transform = ""; el.style.opacity = ""; el.style.rotate = ""; } };

    // Aimed from the clock, so the motion can't drift from what the agent hears. It stops under reduced motion, and the
    // next edge restarts it.
    const step = () => {
      stepTimer = undefined;
      if (stopped) return;
      if (latest.current.quiet) { rest(); return; }
      const t = clock();
      if (!document.hidden) {
        const strip = document.querySelector<HTMLElement>("[data-ringtape]");
        if (strip) { strip.style.transform = `translateX(-${Math.round(tapeStop(t) * TAPE_PX_PER_S)}px)`; moved.add(strip); }
        document.querySelectorAll<HTMLElement>("[data-ripple]").forEach((el, i) => {
          const r = rippleAt(t, i % 2 === 0 ? 0 : 1);
          el.style.transform = r ? `scale(${r.scale})` : ""; el.style.opacity = r ? String(r.opacity) : ""; moved.add(el);
        });
        for (const el of document.querySelectorAll<HTMLElement>("[data-shake]")) { el.style.rotate = ringOn(t) ? (ringBurst(t) % 2 ? "4deg" : "-4deg") : ""; moved.add(el); }
      }
      stepTimer = setTimeout(step, Math.max(1, (nextTapeStep(t) - t) * 1000 + 1));
    };

    const show = (on: boolean, burst: number) => {
      const calm = latest.current.quiet;
      for (const el of document.querySelectorAll<HTMLElement>("[data-ringer]")) { el.dataset.ring = on ? "on" : "off"; touched.add(el); }
      tryTone();
      // Each edge is a stop too: drawn in the same task as the LED, so it costs no frame of its own.
      if (!calm && burst >= 0) { clearTimeout(stepTimer); step(); }
    };
    const schedule = createRingSchedule({ now: () => clock(), setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: handle => clearTimeout(handle as ReturnType<typeof setTimeout>), onChange: show });

    let wait: ReturnType<typeof setTimeout> | undefined;
    function begin() {
      if (started || stopped) return;
      started = true;
      clearTimeout(wait);
      if (!source) { const t0 = performance.now(); clock = () => (performance.now() - t0) / 1000; if (latest.current.tone) setSoundOff(true); }
      schedule.start();
    }
    // The tone starts where the screen is in the cycle (or at its start), and the screen moves to the context's clock.
    function startTone(context: AudioContext) {
      const node = context.createBufferSource();
      node.buffer = toneFor(context, latest.current.sound); node.loop = true;
      node.connect(context.destination);
      const latency = context.outputLatency || context.baseLatency || 0;
      // The sample played at `at` is heard `latency` later: a ring already showing continues from where it will be by then.
      const at = context.currentTime + LEAD_S, offset = started ? clock() + LEAD_S + latency : 0;
      node.start(at, ((offset % RING_PERIOD_S) + RING_PERIOD_S) % RING_PERIOD_S);
      source = node;
      clock = () => context.currentTime - latency - at + offset;
      setAudible(true); setSoundOff(false);
      if (started) { schedule.setClock(() => clock()); if (stepTimer !== undefined) { clearTimeout(stepTimer); step(); } } else begin();
    }
    function tryTone() {
      if (stopped || source || !latest.current.tone) return;
      const run = latest.current.audio();
      run?.wake();
      const context = run?.get();
      if (!context) return;
      if (run!.running() && context.state === "running") { startTone(context); return; }
      if (listening !== context) { listening?.removeEventListener("statechange", tryTone); listening = context; context.addEventListener("statechange", tryTone); }
    }
    hush.current = () => { if (!source) return; try { source.stop(); } catch { } source.disconnect(); source = null; setAudible(false); };
    if (!latest.current.tone) begin();
    else { wait = setTimeout(begin, RESUME_WAIT_MS); tryTone(); }

    return () => {
      stopped = true;
      hush.current = null;
      clearTimeout(wait);
      schedule.stop();
      listening?.removeEventListener("statechange", tryTone);
      clearTimeout(stepTimer);
      rest();
      if (source) { try { source.stop(); } catch { } source.disconnect(); }
      for (const el of touched) delete el.dataset.ring;
      setAudible(false); setSoundOff(false);
    };
  }, [ringing]);

  return { audible, soundOff };
}
