/**
 * There is no administrator to ask on the playground, so the words say a feature is off and never name an
 * environment variable. No dependencies: client components use it.
 */

export const PLAYGROUND_OFF = "Switched off in the playground";

export const PLAYGROUND_WORKSPACE_LABEL = "your workspace";

/** They need public links or a team. */
export const PLAYGROUND_OFF_VIEWS: readonly string[] = ["booking"];

/** lib/playground-seed.ts ids all start `seed_`. */
export function isSampleMeeting(id: string | null | undefined): boolean {
  return typeof id === "string" && id.startsWith("seed_");
}

/** Says "AI" only where AI is on. */
export function defaultTabTitle(name: string, o: { playground: boolean }): string {
  return o.playground ? `${name} · Meeting notes` : `${name} · AI meeting notes`;
}
