import { Badge, type BadgeTone } from "@/components/ui";
import type { AcquisitionProspectStatus } from "@/modules/acquisition/validation";

/**
 * Prospect status → badge tone, once.
 *
 * The list had a two-line ladder and the detail page had a different one
 * (`status === "action_ready" ? "good" : "warning"`), so a converted prospect
 * read green on one screen and amber on the other, and a rejected one read red
 * on one and amber on the other — the same record, two colours, two screens.
 *
 * This sits beside the pages rather than in `components/ui.tsx` (where
 * `leadStatusTone` lives, and where it belongs) only because the shared file is
 * not this change's to touch.
 */
function prospectStatusTone(status: AcquisitionProspectStatus): BadgeTone {
  switch (status) {
    case "action_ready":
    case "converted":
      return "good";
    case "accepted":
      return "accent";
    case "queued":
    case "needs_review":
      return "warning";
    case "rejected":
    case "dismissed":
      return "serious";
    default:
      return "neutral";
  }
}

export function ProspectStatusBadge({
  status,
  label,
}: {
  status: AcquisitionProspectStatus;
  label: string;
}) {
  // The dot: a status that is not colour alone.
  return <Badge tone={prospectStatusTone(status)} className="fx-chip-dot">{label}</Badge>;
}
