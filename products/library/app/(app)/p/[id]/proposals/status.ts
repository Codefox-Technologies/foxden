import type { ProposalStatus } from "@/lib/db/schema";
import type { State } from "@/components/StateChip";

/** A proposal's status as its screens say it. */
export const STATUS_WORDS: Record<ProposalStatus, string> = {
  open: "Waiting for review",
  accepted: "Accepted",
  "partly-accepted": "Partly accepted",
  rejected: "Turned down",
  withdrawn: "Withdrawn",
  superseded: "Left behind by a move",
};

/** Its state's tone (den canon v9, §6): waiting needs doing, accepted went well, the rest are plain. */
export const STATUS_STATE: Record<ProposalStatus, State> = {
  open: "attention",
  accepted: "success",
  "partly-accepted": "success",
  rejected: "quiet",
  withdrawn: "quiet",
  superseded: "quiet",
};
