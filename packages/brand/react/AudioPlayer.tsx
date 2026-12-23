"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { cx } from './cx';
import { useLocale } from './locale';
import { clampSeek, downsamplePeaks, formatMediaTime, mediaDuration, seekAt, seekKey } from './media-state';

/**
 * The frame is measured before paint. Theme roles are resolved through colour probes, so changing the worn product
 * redraws the canvas.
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
