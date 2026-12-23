/**
 * `mobile` is the `phone` column and the person's identity, `direct` their own line, `hq` the switchboard
 * on their record, `company` their company's number. Stored on the call's timeline entry as `via`.
 */
export const CALL_LINES = ["mobile", "direct", "hq", "company"] as const;
export type CallLine = (typeof CALL_LINES)[number];

export function isCallLine(value: unknown): value is CallLine {
  return CALL_LINES.includes(value as CallLine);
}
