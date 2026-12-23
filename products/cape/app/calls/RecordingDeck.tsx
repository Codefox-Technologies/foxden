"use client";

import { type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Waveform } from "@/packages/brand/react/AudioPlayer";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Card, IconButton } from "@/packages/brand/react/controls";
import { Segmented } from "@/packages/brand/react/Filter";
import { ScopeLine } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { seekAt } from "@/packages/brand/react/media-state";
import { Alert } from "@/packages/brand/react/Notice";
import { hueFor } from "@/packages/brand/react/person-hues";
import { SpanLanes, type SpanLane } from "@/packages/brand/react/SpanLanes";
import { decodePeaks } from "@/lib/recording/peaks-decode";
import { type ChannelMode, routeChannels, sideGain } from "./recording-audio";
import { recordingMarks } from "./recording-marks";
import { pauseNote, type PauseSpan } from "./pause-gaps";
import type { TimelineEvent } from "./types";
import { channelPeaks, clock, type WavePeaks } from "./waveform";
import styles from "./Calls.module.css";

/** One size per segment, so the server's cache holds one entry per recording. */
const BUCKETS = 1600;
const modes: { value: ChannelMode; label: string }[] = [{ value: "both", label: "Both sides" }, { value: "customer", label: "Caller" }, { value: "heard", label: "What the caller heard" }];
export interface DeckControls { playFrom(ms: number): void }

const readout = (ms: number) => clock(ms).padStart(5, "0");

/**
 * Nothing is fetched until play is pressed: the audio and its peaks are both access-logged, and opening a call is not playing
 * it. Stereo routes through a channel splitter so "Listen to" can solo a side.
 */
export default function RecordingDeck({ segmentId, durationMs, channels, timeline, anchorAt, onPosition, controls, pauses = [], heldForReview = false }: {
  segmentId: string; durationMs: number | null; channels: number; timeline: TimelineEvent[]; anchorAt: string | null;
  onPosition(ms: number | null): void; controls: RefObject<DeckControls | null>;
  pauses?: PauseSpan[];
  heldForReview?: boolean;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const graph = useRef<{ context: AudioContext; source: MediaElementAudioSourceNode; sides: [GainNode, GainNode]; merger: ChannelMergerNode } | null>(null);
  const peaksFetch = useRef<AbortController | null>(null), audioFetch = useRef<AbortController | null>(null), objectUrl = useRef<string | null>(null);
  const pendingSeek = useRef<number | null>(null), loadRef = useRef<() => Promise<void>>(async () => {});
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [mode, setMode] = useState<ChannelMode>("both");
  const [peaks, setPeaks] = useState<WavePeaks | null>(null);
  const [peaksFailed, setPeaksFailed] = useState(false);
  const [position, setPosition] = useState(0);
  const [mediaMs, setMediaMs] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const stereo = channels !== 1, lanes: 1 | 2 = (peaks ? peaks.channels : channels) === 1 ? 1 : 2;
  const total = peaks?.durationMs ?? durationMs ?? mediaMs;
  const marks = useMemo(() => (total ? recordingMarks(timeline, anchorAt, total) : null), [timeline, anchorAt, total]);
  const lanePeaks = useMemo(() => peaks ? [channelPeaks(peaks, 0), channelPeaks(peaks, 1)] : [undefined, undefined], [peaks]);
  useEffect(() => { graph.current?.sides.forEach((side, c) => { side.gain.value = sideGain(lanePeaks[c]); }); }, [lanePeaks]);

  useEffect(() => {
    const element = audio.current;
    return () => {
      peaksFetch.current?.abort();
      audioFetch.current?.abort();
      element?.pause();
      element?.removeAttribute("src");
      element?.load();
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
      const current = graph.current;
      graph.current = null;
      if (current) {
        current.source.disconnect(); current.sides.forEach(side => side.disconnect()); current.merger.disconnect();
        void current.context.close();
      }
    };
  }, []);

  async function loadPeaks() {
    peaksFetch.current?.abort();
    const controller = peaksFetch.current = new AbortController();
    setPeaksFailed(false);
    try {
      const response = await fetch(`/api/recordings/${encodeURIComponent(segmentId)}/peaks?buckets=${BUCKETS}`, { signal: controller.signal, cache: "no-store", credentials: "same-origin" });
      if (!response.ok) throw new Error(String(response.status));
      const body = await response.json() as { channels: number; durationMs: number; buckets: number; peaks: string };
      if (!controller.signal.aborted) setPeaks({ channels: body.channels, durationMs: body.durationMs, buckets: body.buckets, data: decodePeaks(body.peaks) });
    } catch {
      if (!controller.signal.aborted) setPeaksFailed(true);
    }
  }

  async function load() {
    if (!audio.current || loading) return;
    setError(null);
    try {
      if (stereo && !graph.current) {
        const context = new AudioContext();
        const source = context.createMediaElementSource(audio.current);
        const splitter = context.createChannelSplitter(2);
        const merger = context.createChannelMerger(2);
        const sides: [GainNode, GainNode] = [context.createGain(), context.createGain()];
        graph.current = { context, source, sides, merger };
        source.connect(splitter);
        sides.forEach((side, c) => { splitter.connect(side, c); side.gain.value = sideGain(lanePeaks[c]); });
        routeChannels<AudioNode>(sides, merger, mode);
        merger.connect(context.destination);
      }
      await graph.current?.context.resume();
    } catch {
      setError("Audio could not start. Check your audio device and retry.");
      return;
    }
    if ((stereo && !graph.current) || !audio.current) return;
    // The audio comes down once, whole: the endpoint serves no byte ranges (one fetch, one access-log row), and a
    // browser cannot seek a stream it was not given ranges for.
    const controller = audioFetch.current = new AbortController();
    setLoading(true);
    if (!peaks) void loadPeaks();
    try {
      const response = await fetch(`/api/recordings/${encodeURIComponent(segmentId)}/audio`, { signal: controller.signal, cache: "no-store", credentials: "same-origin" });
      if (!response.ok) throw new Error(String(response.status));
      const url = URL.createObjectURL(await response.blob());
      if (controller.signal.aborted || !audio.current) { URL.revokeObjectURL(url); return; }
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
      objectUrl.current = url;
      audio.current.src = url;
      setLoaded(true);
      const from = pendingSeek.current;
      pendingSeek.current = null;
      if (from !== null) { audio.current.currentTime = from / 1000; setPosition(from); }
      onPosition(from ?? 0);
      void audio.current.play().catch(() => { /* The button stays on Play; pressing it again tries again. */ });
    } catch {
      if (!controller.signal.aborted) setError("The recording couldn’t be played. Press play to try again; if it keeps failing, ask a manager to check it is still kept.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  const seek = useCallback((ms: number) => {
    const el = audio.current;
    if (!el || !total) return;
    const at = Math.min(total, Math.max(0, ms));
    el.currentTime = at / 1000;
    setPosition(at);
    onPosition(at);
  }, [onPosition, total]);
  loadRef.current = load;
  // The press is a gesture, so loading the audio, and its access-log row, follow from it as the play key's do.
  useEffect(() => {
    controls.current = { playFrom(ms) {
      if (loaded && !error) { seek(ms); void audio.current?.play().catch(() => {}); return; }
      pendingSeek.current = ms;
      void loadRef.current();
    } };
    return () => { controls.current = null; };
  }, [controls, loaded, error, seek]);

  const ready = loaded && !error;
  const toggle = () => { if (!ready) void load(); else if (audio.current?.paused) void audio.current.play().catch(() => {}); else audio.current?.pause(); };
  const drag = {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => { if (ready) event.currentTarget.setPointerCapture(event.pointerId); },
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!ready || !total || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const box = event.currentTarget.getBoundingClientRect();
      seek(seekAt(event.clientX - box.left, box.width, total / 1000) * 1000);
    },
    onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (!ready || (event.key !== "PageUp" && event.key !== "PageDown")) return;
      event.preventDefault();
      seek(position + (event.key === "PageUp" ? 30000 : -30000));
    },
  };
  const label = !ready ? (error ? "Retry recording" : "Load recording") : playing ? "Pause recording" : "Play recording";
  const described = marks || pauses.length ? [
    ...pauses.map(pauseNote).map(words => `${words}.`),
    ...(marks?.holds ?? []).map(h => `On hold from ${clock(h.fromMs)} to ${clock(h.toMs)}.`),
    ...(marks?.transfers ?? []).map(t => `Transfer${t.to ? ` to ${t.to}` : ""} at ${clock(t.atMs)}.`),
    ...(marks?.joins ?? []).map(j => `${j.who ?? "Someone"} joined at ${clock(j.atMs)}.`),
  ].join(" ") : "";
  const placed = pauses.filter(p => !p.undone && p.fileFromMs !== null && (p.position === "found" || p.position === "estimated"));
  const spanLanes: SpanLane[] = [
    ...(marks ? [{ id: "line", name: "On the line", spans: marks.line.filter(s => s.kind === "person").map(s => ({ from: s.fromMs / 1000, to: s.toMs / 1000, label: s.label, hue: hueFor(s.label) })) },
      ...(marks.holds.length ? [{ id: "hold", name: "On hold", hue: "bronze" as const, spans: marks.holds.map(h => ({ from: h.fromMs / 1000, to: h.toMs / 1000, tone: "hold" as const })) }] : [])] : []),
    ...(placed.some(p => p.position === "found") ? [{ id: "paused", name: "Recording paused", spans: placed.filter(p => p.position === "found" && p.fileToMs !== null)
      .map(p => ({ from: p.fileFromMs! / 1000, to: p.fileToMs! / 1000, label: "Recording paused for card or ID details" })) }] : []),
  ];
  const events = [
    ...(marks?.transfers ?? []).map(t => ({ at: t.atMs / 1000, label: t.to ? `Transfer to ${t.to}` : "Transfer" })),
    ...(marks?.joins ?? []).map(j => ({ at: j.atMs / 1000, label: `${j.who ?? "Someone"} joined` })),
    ...placed.filter(p => p.position === "estimated").map(p => ({ at: p.fileFromMs! / 1000, label: "Recording paused here, position estimated" })),
  ];
  const wave = (lane: 0 | 1, name: string) => <Waveform label={name} peaks={lanePeaks[lane]} duration={(total ?? 0) / 1000} time={ready ? position / 1000 : 0}
    onSeek={at => seek(at * 1000)} onToggle={toggle} disabled={!ready} {...drag}
    {...(lane === 0 ? { "data-lanes": lanes, "data-peaks": peaks ? "ready" : peaksFailed ? "failed" : undefined, "aria-describedby": described ? `marks-${segmentId}` : undefined } : {})} />;

  return <Card role="region" aria-label="Recording" data-mode={mode}>
    <CardHeader title="Recording" subtitle={stereo ? "The caller, and what the caller heard" : "The caller’s voicemail"}
      actions={stereo && <Segmented label="Listen to" size="sm" options={modes} value={mode} onValueChange={value => {
        setMode(value as ChannelMode);
        if (graph.current) routeChannels<AudioNode>(graph.current.sides, graph.current.merger, value as ChannelMode);
      }} />} />
    <CardBody>
      <div className={styles.transport}>
        <IconButton variant="primary" aria-label={label} title={label} aria-busy={loading || undefined} onClick={toggle}>
          <Icon name={error ? "rotate-cw" : ready && playing ? "pause" : "play"} />
        </IconButton>
        <span className={styles.readout}>{readout(ready ? position : 0)} / {total ? readout(total) : "--:--"}</span>
        {!loaded && <span className={styles.hint}>{loading ? "Loading the recording…" : <><span>Press play to load the recording.</span> <span>Every play is logged.</span></>}</span>}
      </div>
      <ScopeLine scope="Caller">{lanes === 2 ? "Their own voice" : "Their voicemail"}</ScopeLine>
      {wave(0, "Position in recording")}
      {lanes === 2 && <><ScopeLine scope="What the caller heard">The agents, and hold music</ScopeLine>{wave(1, "What the caller heard, position")}</>}
      {total && (spanLanes.length > 0 || events.length > 0) ? <SpanLanes label="Who was on the line, holds and pauses, along the call" scale="full" duration={total / 1000}
        now={ready ? position / 1000 : undefined} lanes={spanLanes} events={events} /> : null}
      {described && <p id={`marks-${segmentId}`} className="fx-sr-only">{described}</p>}
      <div className={styles.notes} aria-live="polite">
        {heldForReview && <Alert tone="warning" size="sm">{pauses.some(p => p.undone) ? "Held for review: the call recorded during a sensitive-details pause"
          : "Held for review: a paused stretch couldn’t be found in this recording"}, so only people who can manage Phone can play it, and it is never sent to AI.</Alert>}
        {pauses.map(p => <p key={p.id} data-pause-note>{pauseNote(p)}</p>)}
        {!anchorAt && <p>Event times can&apos;t be placed on this recording.</p>}
        {peaksFailed && <p>The waveform could not be drawn. The recording still plays.</p>}
      </div>
      {error && <Alert tone="danger" size="sm" live="assertive">{error}</Alert>}
    </CardBody>
    <audio ref={audio} preload="none" aria-label={stereo ? "Call recording" : "Voicemail"} hidden
      onPlay={() => {
        setPlaying(true);
        if (graph.current) void graph.current.context.resume().catch(() => { audio.current?.pause(); setError("Audio is suspended. Retry recording."); });
      }}
      onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
      onTimeUpdate={event => { if (!objectUrl.current) return; const ms = event.currentTarget.currentTime * 1000; setPosition(ms); onPosition(ms); }}
      onLoadedMetadata={event => { if (Number.isFinite(event.currentTarget.duration)) setMediaMs(event.currentTarget.duration * 1000); }}
      onError={() => { if (audio.current?.getAttribute("src")) setError("The recording couldn’t be played. Press play to try again; if it keeps failing, ask a manager to check it is still kept."); }} />
  </Card>;
}
