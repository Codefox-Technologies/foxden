import type { ContactView } from "@/lib/fennec/contact-view";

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
  /** Plan 03 P2: only a presented number can be called back; absent from older payloads. */
  callerClass?: "presented" | "withheld" | "unrecognised" | null;
  calledBackInteractionId?: string | null;
  /** Plan 05 A4: a voicemail's first two transcribed lines; absent from older payloads. */
  transcript?: string[] | null;
  /** The caller's number as people read it ("+1 202 555 0114"); absent from older payloads. */
  callerDisplay?: string | null;
  /** Who Fennec has on the caller's number (the Calls list's contact); absent from older payloads. */
  contact?: ContactView | null;
};

/** Who called, in words: the one Fennec contact on the number, else the number as people read it, else null. Two or more
 * contacts are a picker, never a guess, so they fall back to the number. */
export function callerName(item: Pick<WorkItem, "callerNumber" | "callerDisplay" | "contact">): string | null {
  const people = item.contact?.people ?? [];
  return people.length === 1 ? people[0].name : item.callerDisplay ?? item.callerNumber;
}

export const reasons: Record<WorkItem["reason"], string> = {
  "closed-hours": "Closed hours", "no-agents": "No agents", "timed-out": "Waited too long",
  outage: "Outage", abandoned: "Hung up while waiting",
  // The menu's voicemail key (`lib/engine/menu.ts`): its reason slot was blank.
  menu: "Chose voicemail in the menu",
};

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** "Today, 09:00", "Yesterday, 17:40" or "28 Sep, 09:00" — the year only when it is not this year. */
export function whenLabel(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Time unknown";
  const time = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, now)) return `Today, ${time}`;
  if (sameDay(date, yesterday)) return `Yesterday, ${time}`;
  const day = date.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
  return `${day}, ${time}`;
}

/** How long an item has waited, for the row's mono age: "<1m", "42m", "4h 02m", "3d 04h". */
export function ageLabel(iso: string, now = Date.now()): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "—";
  const minutes = Math.floor(Math.max(0, now - at) / 60_000), hours = Math.floor(minutes / 60), days = Math.floor(hours / 24);
  if (minutes < 1) return "<1m";
  if (hours < 1) return `${minutes}m`;
  if (days < 1) return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
  return `${days}d ${String(hours % 24).padStart(2, "0")}h`;
}
