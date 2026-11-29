import type { ChipTone } from "@/packages/brand/react/controls";
import type { IconName } from "@/packages/brand/react/icons";

/**
 * A form's lifecycle status as a chip: published is live, so it is the success
 * tone (den canon v9, 6: the accent is selection, never a status); draft and
 * closed are quiet; anything else has no opinion. A status carries a word and
 * an icon (canon 5.9), never a colour alone.
 */
export function formStatusTone(status: string): ChipTone {
  if (status === "published") return "success";
  if (status === "draft" || status === "closed") return "quiet";
  return "neutral";
}

export function formStatusLabel(status: string): string {
  return status ? status[0]!.toUpperCase() + status.slice(1) : status;
}

export function formStatusIcon(status: string): IconName {
  if (status === "published") return "circle-check";
  if (status === "closed") return "lock";
  return "pencil";
}
