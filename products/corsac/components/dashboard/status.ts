import type { DocumentStatus } from "@/lib/lifecycle";
import type { ChipTone } from "@/packages/brand/react/controls";

/** Human label for a status chip — the raw enum is not what the reader wants
 *  to see ("pending" reads as "waiting on me", not "out for signature"). */
export function statusChipLabel(status: DocumentStatus): string {
  switch (status) {
    case "draft":
      return "Draft";
    case "pending":
      return "Out for signature";
    case "completed":
      return "Completed";
    case "declined":
      return "Declined";
    case "voided":
      return "Voided";
    case "expired":
      return "Expired";
  }
}

/** Status → the library chip's tone (canon 6: a status is a status colour,
 *  never the accent). Out for signature is the info tone the showroom's
 *  Corsac documents screen draws, not the amber "needs doing". */
export function statusChipTone(status: DocumentStatus): ChipTone {
  switch (status) {
    case "pending":
      return "info";
    case "completed":
      return "success";
    case "declined":
      return "danger";
    default:
      return "quiet";
  }
}

/** The Status facet's options, in the order the figures band reads. */
export const STATUS_FILTER: ReadonlyArray<{ value: DocumentStatus; label: string }> = (
  ["pending", "completed", "draft", "declined", "voided", "expired"] as const
).map((value) => ({ value, label: statusChipLabel(value) }));
