import type { FennecPersonView } from "./fennec-people";

/** Client-safe. The words for the kind and the stage are Fennec's own. */

/** Null for a contact alone. */
export function fennecStanding(p: Pick<FennecPersonView, "kind" | "open" | "deal" | "stage">): string | null {
  const what = p.open ? p.deal || p.kind : p.stage ? p.kind : null;
  if (!what) return null;
  return p.stage ? `${what}, at ${p.stage}` : what;
}

export interface FennecClientLine {
  /** One line per record, however many of its people were on the call. */
  url: string;
  who: string;
  standing: string | null;
  owner: string | null;
}

/** In the order the attendees are listed. Two people on one record are one line; a colleague adds none. */
export function fennecClientLines(
  attendees: readonly { email: string; displayName?: string; isOrgMember: boolean }[],
  people: Readonly<Record<string, FennecPersonView>>,
): FennecClientLine[] {
  const lines = new Map<string, FennecClientLine>();
  for (const a of attendees) {
    if (a.isOrgMember) continue;
    const p = people[a.email.trim().toLowerCase()];
    if (!p || lines.has(p.url)) continue;
    lines.set(p.url, { url: p.url, who: p.company || a.displayName || a.email, standing: fennecStanding(p), owner: p.owner });
  }
  return [...lines.values()];
}
