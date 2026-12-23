import type { CallbackRow } from "@/lib/outbound/callbacks";

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function waitingWords(missed: number, voicemail: number, due: number): string {
  const parts = [missed && plural(missed, "missed call", "missed calls"), voicemail && plural(voicemail, "voicemail", "voicemails"),
    due && plural(due, "callback due", "callbacks due")].filter(Boolean);
  return parts.length ? `${missed + voicemail + due} waiting: ${parts.join(", ")}.` : "Nothing waiting. Missed calls, voicemails and callbacks land here.";
}

export function callbackGroups(rows: CallbackRow[], now: number): { label: string; rows: CallbackRow[] }[] {
  const day = (at: number) => new Date(at).toLocaleDateString("en-GB");
  const today = day(now), tomorrow = day(now + 86_400_000);
  const groups = new Map<string, CallbackRow[]>();
  for (const row of rows) {
    const at = Date.parse(row.dueAt);
    const label = row.state !== "pending" ? "Due now" : day(at) === today ? "Later today" : day(at) === tomorrow ? "Tomorrow"
      : new Date(at).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
    groups.set(label, [...groups.get(label) ?? [], row]);
  }
  return [...groups].map(([label, list]) => ({ label, rows: list }));
}


/** A refusal that is about Cape, not the item (a 503's code), in words that say what to do. Null for anything else. */
export function unavailableWords(code: string | undefined): string | null {
  if (code === "provider_unconfigured") return "No phone provider is connected yet, so this can’t be saved. A manager connects one in Settings → Phone provider.";
  if (code === "phone_system_reconnecting") return "Reconnecting to the phone provider. Try again in a moment.";
  return null;
}
