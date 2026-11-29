/**
 * Pasting people into a room (rooms redesign §6): a list as people paste it, from a mail's To line, a spreadsheet
 * column or a line each, read into one row per address before anything is made, each saying what adding it would
 * do: new, already invited, blocked, or outside the room's allowed domains (still added: the allowed domains are
 * who may invite themselves, never who may be invited). Pure, so the People section previews it as it is typed
 * and `inviteMany` reads it again on the server.
 */
import { normaliseAddress } from "@/lib/outsiders/address";
import { isAllowed, isBlocked, type DomainRules } from "./domains";

export type PlanStatus = "new" | "invited" | "blocked" | "outside" | "repeated";

export interface PlannedInvite {
  name: string;
  email: string;
  status: PlanStatus;
}

export interface InvitePlan {
  rows: PlannedInvite[];
  /** What was pasted that is not an address, as it was written. */
  unread: string[];
}

export const MAX_PASTED = 200;

const ADDRESS = /[^\s<>()",;:]+@[^\s<>()",;:]+\.[A-Za-z0-9-]{2,}/;

/** "ana.de-souza" as "Ana De-Souza": a name to start from when the paste gave none. */
export function nameFromAddress(email: string): string {
  const local = email.split("@")[0]!.replace(/\+.*$/, "");
  return local
    .split(/[._]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toLocaleUpperCase("en-GB") + w.slice(1))
    .join(" ");
}

/** One pasted entry: "Ana Silva <ana@apex.co>", "Ana Silva, ana@apex.co", "ana@apex.co Ana Silva" or the address alone. */
function readEntry(entry: string): { name: string; email: string } | null {
  const found = ADDRESS.exec(entry);
  if (!found) return null;
  const email = normaliseAddress(found[0]);
  if (!email) return null;
  const name = (entry.slice(0, found.index) + " " + entry.slice(found.index + found[0].length)).replace(/[<>"'()\t,;]+/g, " ").replace(/\s+/g, " ").trim();
  return { email, name: (name || nameFromAddress(email)).slice(0, 120) };
}

/** The rows a paste would add, in the order pasted; `invited` is the room's live invitees' addresses. */
export function planInvites(raw: string, room: DomainRules, invited: Iterable<string>): InvitePlan {
  const already = new Set([...invited].map((e) => e.toLowerCase()));
  // A line with one address is one entry, its name around it ("Ana Silva<TAB>ana@…" from a sheet, or "ana@… Ana");
  // a line with several (a mail's To line) is cut after each address and its closing ">".
  const entries = raw.split(/\r?\n/).flatMap((line) => {
    const ends = [...line.matchAll(new RegExp(`${ADDRESS.source}>?`, "g"))].map((m) => m.index! + m[0].length);
    if (ends.length <= 1) return [line];
    return ends.map((end, n) => line.slice(n ? ends[n - 1]! : 0, n === ends.length - 1 ? undefined : end));
  }).map((e) => e.replace(/^[\s,;]+/, "").trim()).filter(Boolean);
  const rows: PlannedInvite[] = [];
  const unread: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const got = readEntry(entry);
    if (!got) {
      unread.push(entry.slice(0, 120));
      continue;
    }
    const status: PlanStatus = seen.has(got.email) ? "repeated" : already.has(got.email) ? "invited" : isBlocked(room, got.email) ? "blocked" : room.allowedDomains.length && !isAllowed(room, got.email) ? "outside" : "new";
    seen.add(got.email);
    rows.push({ ...got, status });
    if (rows.length >= MAX_PASTED) break;
  }
  return { rows, unread };
}

/** The rows adding makes: the new ones, and those outside the allowed domains. */
export const addable = (plan: InvitePlan) => plan.rows.filter((r) => r.status === "new" || r.status === "outside");

export const PLAN_WORDS: Record<PlanStatus, string> = {
  new: "New",
  invited: "Already invited",
  blocked: "Blocked domain",
  outside: "Outside the allowed domains",
  repeated: "Listed twice",
};
