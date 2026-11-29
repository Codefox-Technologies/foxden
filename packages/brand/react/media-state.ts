/** Seconds at the component boundary, normalised peaks in [-1, 1].
 * Promoted from Cape's waveform: each drawn column keeps its loudest sample.
 */
export function mediaDuration(duration: number): number {
  return Number.isFinite(duration) ? Math.max(0, duration) : 0;
}
export function formatMediaTime(seconds: number): string {
  const whole = Math.floor(mediaDuration(seconds));
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
}
export function clampSeek(time: number, duration: number): number {
  return Math.min(mediaDuration(duration), mediaDuration(time));
}
export function seekAt(x: number, width: number, duration: number): number {
  return width > 0 && Number.isFinite(width) ? clampSeek(x / width * mediaDuration(duration), duration) : 0;
}
export function seekKey(time: number, key: string, duration: number, shift = false): number | undefined {
  if (key === 'Home') return 0;
  if (key === 'End') return mediaDuration(duration);
  const direction = key === 'ArrowRight' || key === 'ArrowUp' ? 1 : key === 'ArrowLeft' || key === 'ArrowDown' ? -1 : 0;
  return direction ? clampSeek(time + direction * (shift ? 30 : 5), duration) : undefined;
}
export function downsamplePeaks(peaks: ArrayLike<number>, buckets: number): number[] {
  const count = Math.min(peaks.length, Number.isFinite(buckets) ? Math.max(0, Math.floor(buckets)) : 0);
  return Array.from({ length: count }, (_, index) => {
    const start = Math.floor(index * peaks.length / count), end = Math.floor((index + 1) * peaks.length / count);
    let peak = 0;
    for (let i = start; i < end; i++) { const value = peaks[i]; if (value !== undefined && Number.isFinite(value)) peak = Math.max(peak, Math.min(1, Math.abs(value))); }
    return peak;
  });
}
