/**
 * What a visitor to the Foxden playground (lib/playground.ts) reads where the
 * install's own settings would speak to the person who runs it: there is no
 * such person to ask, so a switched-off feature says so plainly, and never
 * names an environment variable. Dependency-free, so client components take it.
 */

export const PLAYGROUND_OFF = "Switched off in the playground";

/** The workspace's name in "Everyone at ...": a personal playground workspace has no organization to name. */
export const PLAYGROUND_WORKSPACE_LABEL = "your workspace";

/** Rail pages that need public links or a team, neither of which the playground has. */
export const PLAYGROUND_OFF_VIEWS: readonly string[] = ["booking"];

/** A sample meeting the playground seeded (lib/playground-seed.ts ids all start `seed_`): nothing real wrote it. */
export function isSampleMeeting(id: string | null | undefined): boolean {
  return typeof id === "string" && id.startsWith("seed_");
}

/** The tab title's default half: it says "AI" only where AI is on. */
export function defaultTabTitle(name: string, o: { playground: boolean }): string {
  return o.playground ? `${name} · Meeting notes` : `${name} · AI meeting notes`;
}
