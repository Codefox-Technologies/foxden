import type { CallSummary } from "./types";

/** Where a call's caller history lives: addressed by the call, so no phone number is ever in a URL (plan 02 P2, PD-8). */
export const callerHref = (interactionId: string) => `/calls/${encodeURIComponent(interactionId)}/caller`;
/** A caller who is not a number to look up, in words. */
export function callerWord(callerClass: CallSummary["callerClass"]) {
  return callerClass === "withheld" ? "Number withheld" : callerClass === "unrecognised" ? "Unrecognised number" : "No caller number";
}
/** A contact nobody answered, in the worklist's words (the caller page and the console's offer card say it alike). */
export const unservedWords: Record<string, string> = {
  voicemail: "Voicemail", abandoned: "Hung up waiting", "timed-out": "Waited too long", "closed-hours": "Closed hours",
  rejected: "No agents", "unserved-unknown": "Not answered",
};
