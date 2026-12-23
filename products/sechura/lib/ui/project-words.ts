import { shortDate } from "@codefox/shared/format/index.ts";

/** Client-safe. */
export const counted = (count: number, one: string) => `${count.toLocaleString("en-GB")} ${one}${count === 1 ? "" : "s"}`;

export const ledBy = (lead: string | null, client: string | null) =>
  !lead ? client : client ? `${client}, led by ${lead}` : `Led by ${lead}`;

export function standing(p: { state: "late" | "open" | "undated" | "done" | "empty"; late: number; end: string | null }, today: string): string {
  if (p.state === "empty") return "No tasks yet";
  if (p.state === "done") return "All done";
  const day = (iso: string) => shortDate(new Date(`${iso}T00:00:00Z`), { now: new Date(`${today}T00:00:00Z`), timeZone: "UTC" });
  const by = !p.end ? "" : p.end < today ? `, was due ${day(p.end)}` : `, due ${day(p.end)}`;
  if (p.state === "late") return `${counted(p.late, "task")} late${by}`;
  return p.state === "undated" ? "No dates yet" : `On track${by}`;
}
