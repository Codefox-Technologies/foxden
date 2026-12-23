import type { ChipTone } from "@/packages/brand/react/controls";
import type { IconName } from "@/packages/brand/react/icons";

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
