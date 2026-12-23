import { clockTime, dayLabel } from "@codefox/shared/format/index.ts";
import type { CallerContact } from "@/lib/calls/caller-history";

export const ENDED: Record<CallerContact, string> = {
  answered: "Answered", missed: "Missed", voicemail: "Left a voicemail", unanswered: "We called, not answered", live: "On a call now", unknown: "No outcome",
};

export const when = (iso: string) => `${dayLabel(iso)}, ${clockTime(iso)}`;

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
