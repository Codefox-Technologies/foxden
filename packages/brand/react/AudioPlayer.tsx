"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { cx } from './cx';
import { Icon } from './icons';
import { IconButton } from './controls';
import { useLocale } from './locale';
import { clampSeek, downsamplePeaks, formatMediaTime, mediaDuration, seekAt, seekKey } from './media-state';

/** Cape's canvas peaks promoted into a transport-independent seek control.
 * The containing frame is measured before paint; theme roles are resolved
 * through colour probes, so changing the worn product redraws the canvas.
 */
export interface WaveformProps extends Omit<ComponentProps<'div'>, 'onChange'> {
  /** Amplitude samples, normalised to the 0 to 1 range for drawing. */
  peaks?: ArrayLike<number>;
  /** Total media duration in seconds. */
  duration: number;
  /** Current playback position in seconds; defaults to 0. */
  time?: number;
  /** Accessible name of the waveform or seek slider. */
  label: string;
  /** Called with the requested position in seconds; enables seeking. */
  onSeek?: (time: number) => void;
  /** Called on Space to toggle playback when seeking is enabled. */
  onToggle?: () => void;
  /** Disables seeking and keyboard playback controls. */
  disabled?: boolean;
}
const useBeforePaint = typeof window === 'undefined' ? useEffect : useLayoutEffect;
/** Draws media peaks with the current position and optional pointer and keyboard seeking. */
export function Waveform({ peaks, duration, time = 0, label, onSeek, onToggle, disabled, className, onKeyDown, onPointerDown, ref, ...props }: WaveformProps) {
  const m = useLocale().messages.media;
  const frame = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0), [palette, setPalette] = useState(0);
  const total = mediaDuration(duration), position = clampSeek(time, total), interactive = !!onSeek && !disabled && total > 0;
  useBeforePaint(() => {
    const element = frame.current;
    if (!element) return;
    const measure = () => setWidth(Math.max(0, Math.floor(element.getBoundingClientRect().width)));
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(element);
    const themed = new MutationObserver(() => setPalette(version => version + 1));
    for (let parent: Element | null = element; parent; parent = parent.parentElement) themed.observe(parent, { attributes: true, attributeFilter: ['class', 'style', 'data-product', 'data-theme', 'data-den'] });
    const media = window.matchMedia('(prefers-color-scheme: dark)'), update = () => setPalette(version => version + 1);
    media.addEventListener('change', update);
    return () => { observer?.disconnect(); themed.disconnect(); media.removeEventListener('change', update); };
  }, []);
  useBeforePaint(() => {
    const element = canvas.current, root = frame.current;
    if (!element || !root || !width) return;
    const context = element.getContext('2d');
    if (!context) return;
    const ratio = window.devicePixelRatio || 1, height = 56;
    element.width = Math.round(width * ratio); element.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const colour = (part: string) => getComputedStyle(root.querySelector(`[data-wave-colour="${part}"]`)!).color;
    const accent = colour('played'), line = colour('remaining'), ink = colour('now');
    const columns = downsamplePeaks(peaks ?? [], Math.max(1, Math.floor(width / 3)));
    const now = total ? position / total * width : 0;
    if (!columns.length) { context.fillStyle = line; context.fillRect(0, height / 2, width, 1); }
    columns.forEach((peak, index) => {
      const x = index / columns.length * width, bar = Math.max(1, peak * (height - 12));
      context.fillStyle = x < now ? accent : line;
      context.fillRect(x, (height - bar) / 2, Math.min(2, width / columns.length), bar);
    });
    if (total) { context.fillStyle = ink; context.fillRect(Math.min(width - 1, Math.round(now)), 2, 1, height - 4); }
  }, [width, palette, peaks, total, position]);
  return <div ref={frame} className="fx-waveform-frame">
    <div {...props} ref={ref} className={cx('fx-waveform', className)} role={onSeek ? 'slider' : 'img'}
      tabIndex={interactive ? 0 : undefined} aria-label={label} aria-disabled={onSeek ? !interactive : undefined}
      aria-valuemin={onSeek ? 0 : undefined} aria-valuemax={onSeek ? total : undefined} aria-valuenow={onSeek ? position : undefined}
      aria-valuetext={onSeek ? m.position(formatMediaTime(position), formatMediaTime(total)) : undefined}
      onKeyDown={event => {
        onKeyDown?.(event);
        if (event.defaultPrevented || !interactive || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
        if (event.key === ' ' && onToggle) { event.preventDefault(); if (!event.repeat) onToggle(); return; }
        const next = seekKey(position, event.key, total, event.shiftKey);
        if (next !== undefined) { event.preventDefault(); onSeek?.(next); }
      }}
      onPointerDown={event => {
        onPointerDown?.(event);
        if (event.defaultPrevented || !interactive || event.button !== 0) return;
        event.currentTarget.focus();
        const rect = event.currentTarget.getBoundingClientRect();
        onSeek?.(seekAt(event.clientX - rect.left, rect.width, total));
      }}>
      <canvas ref={canvas} aria-hidden="true" />
      <span className="fx-wave-played" data-wave-colour="played" aria-hidden="true" />
      <span className="fx-wave-remaining" data-wave-colour="remaining" aria-hidden="true" />
      <span className="fx-wave-now" data-wave-colour="now" aria-hidden="true" />
    </div>
  </div>;
}

export interface AudioPlayerProps extends Omit<ComponentProps<'div'>, 'onTimeUpdate'> {
  /** Recording URL; changing it starts a new media session. */
  src: string;
  /** Amplitude samples used to draw the waveform. */
  peaks?: ArrayLike<number>;
  /** Fallback duration in seconds before metadata loads; defaults to 0. */
  duration?: number;
  /** Recording name displayed and used to label playback controls. */
  label: string;
  /** Called with the position in seconds on seeking and playback updates. */
  onTime?: (time: number) => void;
  /** Controlled playback position in seconds. */
  currentTime?: number;
  /** Initial playback position in seconds; defaults to 0. */
  defaultTime?: number;
  /** Pauses playback and disables player controls. */
  disabled?: boolean;
  /** Native audio attributes, event handlers and ref passed to the media element. */
  audioProps?: Omit<ComponentProps<'audio'>, 'src' | 'children' | 'controls'>;
}
/** A changed source is a new media session, clearing stale duration and errors. */
export function AudioPlayer(props: AudioPlayerProps) { return <AudioSession key={props.src} {...props} />; }
function AudioSession({ src, peaks, duration = 0, label, onTime, currentTime, defaultTime = 0, disabled, audioProps, className, ...props }: AudioPlayerProps) {
  const m = useLocale().messages.media;
  const id = useId(), audio = useRef<HTMLAudioElement>(null), request = useRef(0);
  const [enhanced, setEnhanced] = useState(false), [playing, setPlaying] = useState(false), [started, setStarted] = useState(false), [loading, setLoading] = useState(false);
  const [time, setTime] = useState(defaultTime), [mediaTotal, setMediaTotal] = useState(0), [error, setError] = useState('');
  const total = mediaTotal || mediaDuration(duration), position = clampSeek(currentTime ?? time, total);
  useEffect(() => { setEnhanced(true); return () => { request.current++; }; }, []);
  useEffect(() => { if (disabled) { request.current++; audio.current?.pause(); setLoading(false); } }, [disabled]);
  useEffect(() => {
    const element = audio.current;
    if (element && currentTime !== undefined && element.readyState >= 1 && Math.abs(element.currentTime - position) > 0.05) element.currentTime = position;
  }, [currentTime, position]);
  const seek = (next: number) => {
    const element = audio.current;
    if (!element || disabled) return;
    const target = clampSeek(next, total);
    try { element.currentTime = target; } catch { /* Metadata will apply the pending position. */ }
    setTime(target); onTime?.(target);
  };
  const toggle = async () => {
    const element = audio.current;
    if (!element || disabled || !src) return;
    if (!element.paused || loading) { request.current++; element.pause(); setLoading(false); return; }
    const token = ++request.current;
    setError(''); setLoading(true);
    try { await element.play(); }
    catch { if (request.current === token) setError(m.playFailed); }
    finally { if (request.current === token) setLoading(false); }
  };
  return <div {...props} className={cx('fx-audio-player', className)} role="group" aria-label={props['aria-label'] ?? label}>
    <div className="fx-audio-head">
      {enhanced && <IconButton className="fx-audio-play" type="button" aria-describedby={`${id}-help`} aria-label={playing || loading ? m.pause(label) : m.play(label)} disabled={disabled || !src} onClick={() => void toggle()}><Icon name={playing || loading ? 'pause' : 'play'} /></IconButton>}
      <span className="fx-file-label">{label}</span><span className="fx-audio-time">{formatMediaTime(position)} / {formatMediaTime(total)}</span>
    </div>
    {enhanced && <Waveform peaks={peaks} duration={total} time={position} label={m.positionIn(label)} onSeek={seek} onToggle={() => void toggle()} disabled={disabled || !src} aria-describedby={`${id}-help`} />}
    <audio {...audioProps} ref={element => { audio.current = element; if (typeof audioProps?.ref === 'function') return audioProps.ref(element); if (audioProps?.ref) audioProps.ref.current = element; }} src={src || undefined} controls={!enhanced} className={cx('fx-audio-native', audioProps?.className)} preload={audioProps?.preload ?? 'metadata'} aria-label={label}
      onLoadedMetadata={event => { const element = event.currentTarget; setMediaTotal(mediaDuration(element.duration)); const target = clampSeek(currentTime ?? time, element.duration); if (target) element.currentTime = target; audioProps?.onLoadedMetadata?.(event); }}
      onDurationChange={event => { setMediaTotal(mediaDuration(event.currentTarget.duration)); audioProps?.onDurationChange?.(event); }}
      onTimeUpdate={event => { const next = event.currentTarget.currentTime; setTime(next); onTime?.(next); audioProps?.onTimeUpdate?.(event); }}
      onPlay={event => { setPlaying(true); setStarted(true); audioProps?.onPlay?.(event); }}
      onPause={event => { setPlaying(false); setLoading(false); audioProps?.onPause?.(event); }}
      onPlaying={event => { setPlaying(true); setLoading(false); audioProps?.onPlaying?.(event); }}
      onWaiting={event => { setLoading(true); audioProps?.onWaiting?.(event); }}
      onEnded={event => { setPlaying(false); setLoading(false); audioProps?.onEnded?.(event); }}
      onError={event => { setError(m.unavailable); setPlaying(false); setLoading(false); audioProps?.onError?.(event); }} />
    <div className="fx-audio-foot"><span id={`${id}-help`} className="fx-visually-hidden">{m.keysHelp}</span><span className="fx-file-meta" role="status">{loading ? m.loadingRecording : playing ? m.playing : started ? m.paused : ''}</span></div>
    {error && <p className="fx-form-error" role="alert"><Icon name="alert" size={14} />{error}</p>}
  </div>;
}
