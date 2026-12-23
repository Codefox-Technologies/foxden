import { clockTime, dayLabel } from "@codefox/shared/format/index.ts";
import { callerNameFrom, type ContactView } from "@/lib/fennec/contact-view";
import type { CallbackRow } from "@/lib/outbound/callbacks";

export type WorkItem = {
  id: string;
  kind: "voicemail" | "missed";
  interactionId: string;
  createdAt: string;
  numberLabel: string | null;
  clientLabel: string;
  callerNumber: string | null;
  reason: "closed-hours" | "no-agents" | "timed-out" | "outage" | "abandoned" | "menu";
  voicemail: { segmentId: string; durationMs: number | null; importState: string } | null;
  claimedBy: { userId: string; name: string } | null;
  state: "open" | "claimed" | "done";
  /** Only a presented number can be called back; absent from older payloads. */
  callerClass?: "presented" | "withheld" | "unrecognised" | null;
  calledBackInteractionId?: string | null;
  /** Absent from older payloads. */
  transcript?: string[] | null;
  /** Absent from older payloads. */
  callerDisplay?: string | null;
  /** Absent from older payloads. */
  contact?: ContactView | null;
  /** Absent from older payloads. */
  fennecOwner?: { name: string; yours: boolean } | null;
  /** Absent from older payloads. */
  clientId?: string;
  savedContact?: { id: string; name: string; company: string | null; clientId: string } | null;
  /** Absent from older payloads. */
  doneAt?: string | null;
  doneBy?: { userId: string; name: string } | null;
  doneNote?: string | null;
};

/** Two or more contacts are never guessed between: they fall back to the number. */
export function callerName(item: Pick<WorkItem, "callerNumber" | "callerDisplay" | "contact">): string | null {
  const people = item.contact?.people ?? [];
  return people.length === 1 ? people[0].name : item.callerDisplay ?? item.callerNumber;
}

export function whoCalled(item: Pick<WorkItem, "callerNumber" | "callerDisplay" | "contact" | "savedContact">): string | null {
  return callerNameFrom(item.contact, item.savedContact) ?? callerName(item);
}
export const callbackWho = (row: Pick<CallbackRow, "callerNumber" | "savedContact">): string => row.savedContact?.name ?? row.callerNumber;

/** Here, not in the client page, so the server page can read them. */
export type FollowTab = "missed" | "voicemail" | "callbacks";
export const FOLLOW_TABS: FollowTab[] = ["missed", "voicemail", "callbacks"];

export const kindWord = (kind: WorkItem["kind"]) => kind === "voicemail" ? "Voicemail" : "Missed call";

export const reasons: Record<WorkItem["reason"], string> = {
  "closed-hours": "Called when closed", "no-agents": "Nobody was available", "timed-out": "Waited too long",
  outage: "Phones were down", abandoned: "Hung up while waiting",
  menu: "Chose voicemail in the menu",
};

export function whenLabel(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Time unknown";
  return `${dayLabel(date, { now })}, ${clockTime(date)}`;
}

export function ageLabel(iso: string, now = Date.now()): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "—";
  const minutes = Math.floor(Math.max(0, now - at) / 60_000), hours = Math.floor(minutes / 60), days = Math.floor(hours / 24);
  if (minutes < 1) return "<1m";
  if (hours < 1) return `${minutes}m`;
  if (days < 1) return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
  return `${days}d ${String(hours % 24).padStart(2, "0")}h`;
}
