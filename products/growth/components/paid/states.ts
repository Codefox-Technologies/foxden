import type { GrowthState } from "@/components/moments/StateMark";
import type { AudienceState, ConversionSendState, ConversionState } from "@/lib/db/schema";
// Paid's own word for where an audience is synced; the schema index's `DestinationState` is another
// area's.
import type { DestinationState } from "@/lib/db/schema/paid";
import { waitingWords } from "@/lib/outward/words";

/** `unsent`: nothing sent anywhere yet. `decide`: a person who can manage Growth. */
export function audienceMark(state: AudienceState, failing: boolean, decide: boolean, unsent = false): { state: GrowthState; label: string } {
  if (state === "draft") return { state: "draft", label: "Draft" };
  if (state === "waiting") return { state: "waiting", label: waitingWords(decide) };
  if (state === "paused") return { state: "paused", label: "Paused" };
  if (state === "removed") return { state: "archived", label: "Removed" };
  if (failing) return { state: "failed", label: "Needs a look" };
  // Released, but no platform has been sent anything yet: it is not "In step" until the first sync has
  // run.
  return unsent ? { state: "scheduled", label: "First sync due" } : { state: "sent", label: "In step" };
}

/** Every destination still to be sent its first sync (none removed counts). */
export const unsent = (ds: ReadonlyArray<{ state: DestinationState }>) => {
  const open = ds.filter((d) => d.state !== "removed");
  return open.length > 0 && open.every((d) => d.state === "pending");
};

export const DESTINATION_WORDS: Readonly<Record<DestinationState, string>> = {
  pending: "Not sent yet",
  sending: "Sending",
  in_step: "In step",
  building: "Building",
  too_small: "Too few matched",
  paused: "Paused",
  failed: "Needs a look",
  removed: "Removed",
};

export function conversionMark(state: ConversionState, decide: boolean): { state: GrowthState; label: string } {
  if (state === "draft") return { state: "draft", label: "Draft" };
  if (state === "waiting") return { state: "waiting", label: waitingWords(decide) };
  if (state === "paused") return { state: "paused", label: "Paused" };
  if (state === "archived") return { state: "archived", label: "Archived" };
  return { state: "live", label: "Sending" };
}

export function sendMark(state: ConversionSendState): GrowthState {
  if (state === "sent") return "sent";
  if (state === "waiting" || state === "due") return "scheduled";
  if (state === "checking") return "sending";
  if (state === "refused" || state === "failed") return "failed";
  return "cancelled";
}

export function destinationMark(state: DestinationState): GrowthState {
  if (state === "in_step") return "sent";
  if (state === "sending") return "sending";
  if (state === "building" || state === "too_small") return "partly";
  if (state === "paused") return "paused";
  if (state === "failed") return "failed";
  if (state === "removed") return "archived";
  return "draft";
}
