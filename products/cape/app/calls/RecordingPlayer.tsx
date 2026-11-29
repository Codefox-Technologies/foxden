"use client";

import { useEffect, useRef, useState } from "react";
import { Waveform } from "@/packages/brand/react/AudioPlayer";
import { Button } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Alert } from "@/packages/brand/react/Notice";
import { decodePeaks } from "@/lib/recording/peaks-decode";
import { durationLabel } from "./types";
import { channelPeaks, clock, type WavePeaks } from "./waveform";
import styles from "./Calls.module.css";

/** The deck's bucket count, so the server's peaks cache holds one entry per recording whichever screen asked. */
const BUCKETS = 1600;

/**
 * The worklist's inline voicemail player: a key, the voicemail as the library's waveform, and the time in mono.
 * Nothing is fetched until "Load voicemail" is pressed — the audio and its peaks are both authorised and access-logged —
 * and then the press plays it. The audio comes down whole (the endpoint serves no byte ranges), so the lane can seek.
 * (`mono` is the worklist's word for this player.)
 */
export default function RecordingPlayer({ segmentId, durationMs = null, from }: { segmentId: string; mono: true; durationMs?: number | null;
  /** Review F5 (M9): whose voicemail, so a list of them does not read "Position in voicemail" over and over. */
  from?: string }) {
  const audio = useRef<HTMLAudioElement>(null);
  const fetches = useRef<AbortController | null>(null), objectUrl = useRef<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [peaks, setPeaks] = useState<WavePeaks | null>(null);
  const [position, setPosition] = useState(0);
  const [mediaMs, setMediaMs] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const total = peaks?.durationMs ?? mediaMs ?? durationMs;

  useEffect(() => {
    const element = audio.current;
    return () => {
      fetches.current?.abort();
      element?.pause();
      element?.removeAttribute("src");
      element?.load();
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    };
  }, []);

  async function load() {
    if (!audio.current || loading) return;
    setError(null);
    const controller = fetches.current = new AbortController();
    const get = (what: string) => fetch(`/api/recordings/${encodeURIComponent(segmentId)}/${what}`, { signal: controller.signal, cache: "no-store", credentials: "same-origin" });
    setLoading(true);
    // Fetch only after a gesture; both endpoints authorise and audit. A waveform that can't be drawn leaves the hairline.
    if (!peaks) void get(`peaks?buckets=${BUCKETS}`).then(async response => {
      if (!response.ok) return;
      const body = await response.json() as { channels: number; durationMs: number; buckets: number; peaks: string };
      if (!controller.signal.aborted) setPeaks({ channels: body.channels, durationMs: body.durationMs, buckets: body.buckets, data: decodePeaks(body.peaks) });
    }).catch(() => {});
    try {
      const response = await get("audio");
      if (!response.ok) throw new Error(String(response.status));
      const url = URL.createObjectURL(await response.blob());
      if (controller.signal.aborted || !audio.current) { URL.revokeObjectURL(url); return; }
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
      objectUrl.current = url;
      audio.current.src = url;
      setLoaded(true);
      void audio.current.play().catch(() => { /* The key stays on Play; pressing it tries again. */ });
    } catch {
      if (!controller.signal.aborted) setError("Recording is unavailable or access was denied. Retry recording.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  const seek = (ms: number) => {
    const el = audio.current;
    if (!el || !total) return;
    const at = Math.min(total, Math.max(0, ms));
    el.currentTime = at / 1000;
    setPosition(at);
  };
  const ready = loaded && !error;
  const toggle = () => { if (!ready) void load(); else if (audio.current?.paused) void audio.current.play().catch(() => {}); else audio.current?.pause(); };
  const label = !ready ? (error ? "Retry voicemail" : "Load voicemail") : playing ? "Pause voicemail" : "Play voicemail";
  return <section className={styles.voicemail} aria-label="Voicemail audio">
    <Button size="sm" aria-busy={loading || undefined} onClick={toggle}><Icon name={error ? "rotate-cw" : ready && playing ? "pause" : "play"} />{label}</Button>
    <div className={styles.vmLane}>
      <Waveform label={from ? `Position in voicemail from ${from}` : "Position in voicemail"} peaks={peaks ? channelPeaks(peaks, 0) : undefined}
        duration={(total ?? 0) / 1000} time={ready ? position / 1000 : 0} onSeek={at => seek(at * 1000)} onToggle={toggle} disabled={!ready}
        data-peaks={peaks ? "ready" : undefined} />
    </div>
    <span className={styles.mono}>{loaded ? `${clock(position)} / ${total ? clock(total) : "--:--"}` : loading ? "Loading…" : total === null ? "Length unknown" : durationLabel(total)}</span>
    {!loaded && <span className={styles.muted}>Every play is logged.</span>}
    <audio ref={audio} preload="none" aria-label="Voicemail" hidden
      onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
      onTimeUpdate={event => { if (objectUrl.current) setPosition(event.currentTarget.currentTime * 1000); }}
      onLoadedMetadata={event => { if (Number.isFinite(event.currentTarget.duration)) setMediaMs(event.currentTarget.duration * 1000); }}
      onError={() => { if (audio.current?.getAttribute("src")) setError("Recording is unavailable or access was denied. Retry recording."); }} />
    {error && <div className={styles.vmError}><Alert tone="danger" size="sm" live="assertive">{error}</Alert></div>}
  </section>;
}
