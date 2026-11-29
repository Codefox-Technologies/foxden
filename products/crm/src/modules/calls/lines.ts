/**
 * Which of the person's numbers a call reached: their own (`mobile`, the
 * `phone` column and their identity; `direct`, their own line), the
 * switchboard on their record (`hq`), or their company's number (`company`).
 * Stored on the call's timeline entry as `via`, so the call can say "via HQ
 * line" wherever its person is shown.
 */
export const CALL_LINES = ["mobile", "direct", "hq", "company"] as const;
export type CallLine = (typeof CALL_LINES)[number];

export function isCallLine(value: unknown): value is CallLine {
  return CALL_LINES.includes(value as CallLine);
}
