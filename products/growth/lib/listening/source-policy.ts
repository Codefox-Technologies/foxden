import { OPEN_SOURCES, sourceOf } from "./sources";

/** An agent files a link directly. There is no reader to schedule or configure. */
export const AGENT_SOURCE = { id: "agent", label: "Filed by agents" } as const;

/** Connected accounts have network names even when a network has no public search reader. */
export const SOURCE_WORDS: Readonly<Record<string, string>> = {
  ...Object.fromEntries(OPEN_SOURCES.filter(s => s.replyNetwork).map(s => [s.id, s.inboxLabel ?? s.label])),
  thread: "Followed links",
  [AGENT_SOURCE.id]: AGENT_SOURCE.label,
  linkedin: "LinkedIn",
  facebook: "Facebook",
  instagram: "Instagram",
  ...Object.fromEntries(OPEN_SOURCES.filter(s => !s.replyNetwork).map(s => [s.id, s.inboxLabel ?? s.label])),
};

export const HEADLINE_SOURCES = OPEN_SOURCES.filter(s => s.headlineStays).map(s => s.id);
export const BOUNDED_SOURCES = OPEN_SOURCES.filter(s => s.keepHours != null).map(s => s.id);

/** The row can narrow a definition's terms. It can never extend them. Providers supply their own row. */
export function mayUseWords(source: string, enabled: boolean | null) {
  return source === "own" || (enabled === true && (sourceOf(source)?.sendsToAi ?? source.startsWith("provider:")));
}

export function sourceHours(source: string, saved?: number | null): number | null {
  const max = sourceOf(source)?.keepHours;
  return max == null ? saved ?? null : saved == null ? max : Math.min(max, saved);
}

export function sourceCredit(source: string, alsoOn: readonly string[] = []) {
  for (const id of [source, ...alsoOn]) {
    const credit = sourceOf(id)?.credit;
    if (credit) return credit;
  }
  return undefined;
}
