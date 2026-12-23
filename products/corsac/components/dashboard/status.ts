import type { DocumentStatus } from "@/lib/lifecycle";
import type { ChipTone } from "@/packages/brand/react/controls";

/** "pending" reads as "waiting on me", not "out for signature". */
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

/** A status is a status colour, never the accent. */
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
