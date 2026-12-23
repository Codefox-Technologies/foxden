import type { CallSummary } from "./types";

/** Where a call's caller history lives: addressed by the call, so no phone number is ever in a URL. */
export const callerHref = (interactionId: string) => `/calls/${encodeURIComponent(interactionId)}/caller`;
export function callerWord(callerClass: CallSummary["callerClass"]) {
  return callerClass === "withheld" ? "Number withheld" : callerClass === "unrecognised" ? "Unrecognised number" : "No caller number";
}
export const unservedWords: Record<string, string> = {
  voicemail: "Voicemail", abandoned: "Hung up while waiting", "timed-out": "Waited too long", "closed-hours": "Rang while closed",
  rejected: "No one available", "unserved-unknown": "Not answered",
};
