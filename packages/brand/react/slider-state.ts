/** Native range arithmetic, shared by pointer changes and ten-step page keys. */
export type SliderBounds = { min: number; max: number; step: number };
export function snapValue(value: number, { min, max, step }: SliderBounds): number {
  const stride = Number.isFinite(step) && step > 0 ? step : 1;
  const safe = Number.isFinite(value) ? value : min;
  const lastStep = Math.floor((Math.max(min, max) - min) / stride + 1e-10);
  const steps = Math.max(0, Math.min(lastStep, Math.round((safe - min) / stride)));
  return Number((min + steps * stride).toFixed(10));
}
export function sliderKey(value: number, key: string, bounds: SliderBounds): number | null {
  if (key !== 'PageUp' && key !== 'PageDown') return null;
  return snapValue(value + (key === 'PageUp' ? 10 : -10) * bounds.step, bounds);
}
export function percentage(value: number, min: number, max: number): number { return max <= min ? 0 : Math.max(0, Math.min(100, (value - min) / (max - min) * 100)); }
