import type { AppId } from "@codefox/shared/contracts/events.ts";

/** Apart from `bring-in.ts` so the dialog can read a list without the server's modules. */

export const MAX_PEOPLE = 30;

export interface Invitee {
  email: string;
  name?: string | null;
}

const ADDRESS = /[^\s<>"',;:()[\]]+@[^\s<>"',;:()[\]@]+\.[^\s<>"',;:()[\]@]+/g;

/** What holds no address comes back as `unreadable`, so a typo is shown and never dropped. */
export function parseAddresses(text: string): { people: Invitee[]; unreadable: string[] } {
  const people: Invitee[] = [];
  const unreadable: string[] = [];
  const seen = new Set<string>();
  for (const chunk of text.split(/[\n\r,;]+/)) {
    const part = chunk.trim();
    if (!part) continue;
    const found = part.match(ADDRESS) ?? [];
    if (found.length === 0) {
      unreadable.push(part.slice(0, 80));
      continue;
    }
    // A name only when the part is one person: `Alex Rivera <alex@acme.com>`.
    const name = found.length === 1 ? part.replace(found[0]!, "").replace(/[<>"']/g, "").trim() : "";
    for (const raw of found) {
      const email = raw.replace(/\.+$/, "").toLowerCase();
      if (seen.has(email)) continue;
      seen.add(email);
      people.push({ email, name: name || null });
    }
  }
  return { people, unreadable };
}

export interface BroughtIn {
  email: string;
  /**
   * `given`: an existing person got products. `unchanged`: they hold all of it, or this is the same press twice.
   * `refused`: `note` says why.
   */
  result: "invited" | "given" | "unchanged" | "refused";
  apps: Array<{ app: AppId; role: string }>;
  /**
   * `failed`: asked for and did not go out. `no_sender`: asked for, and this server has none. `not_asked`: the
   * Owner did not ask. `none`: nothing to mail about.
   */
  mail: "sent" | "failed" | "no_sender" | "not_asked" | "none";
  /** Only when no mail carried it. Shown once: only its hash is kept. */
  url?: string;
  /** Its link no longer works. */
  replacedEarlier?: boolean;
  note?: string;
}
