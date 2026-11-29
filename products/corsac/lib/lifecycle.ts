export interface LifecycleTimestamps {
  sentAt: Date | null;
  completedAt: Date | null;
  declinedAt: Date | null;
  voidedAt: Date | null;
  expiresAt: Date | null;
}
export type DocumentStatus = "draft" | "pending" | "completed" | "declined" | "voided" | "expired";

/** Spec §4 precedence: voided > declined > completed > expired > pending > draft. */
export function deriveStatus(t: LifecycleTimestamps, now: Date = new Date()): DocumentStatus {
  if (t.voidedAt) return "voided";
  if (t.declinedAt) return "declined";
  if (t.completedAt) return "completed";
  if (t.expiresAt && t.expiresAt <= now && t.sentAt) return "expired";
  if (t.sentAt) return "pending";
  return "draft";
}
