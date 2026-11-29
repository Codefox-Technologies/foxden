/** The chassis' motion tokens, read where a component animates from script (element.animate, or a
 * phase timed against a CSS transition). Reading them keeps one duration and one curve for the suite,
 * and follows reduced motion for free: den.css collapses every duration to 0.01ms there. */

/** A CSS time ("180ms", "0.26s") in milliseconds; anything unreadable is 0, so the caller skips. */
export function parseDuration(value: string): number {
  const match = value.trim().match(/^(-?\d*\.?\d+)(ms|s)$/);
  if (!match) return 0;
  const amount = Number(match[1]) * (match[2] === 's' ? 1000 : 1);
  return Number.isFinite(amount) && amount > 0 ? amount : 0;
}

/** A duration token on an element, in milliseconds; under 1ms means "do not animate". */
export function motionMs(element: Element, token: '--fx-motion' | '--fx-motion-slow' | '--fx-motion-press'): number {
  return parseDuration(getComputedStyle(element).getPropertyValue(token));
}

/** The settling curve, for an animation that simply arrives; a plain ease if the chassis is absent. */
export function motionEase(element: Element): string {
  return getComputedStyle(element).getPropertyValue('--fx-ease').trim() || 'ease';
}
