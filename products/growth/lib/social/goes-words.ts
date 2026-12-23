/**
 * "As asked" with a time that has passed goes now, and says so: the confirm of an act that cannot be called back
 * never says otherwise. Client-safe.
 */
export function goesWords(input: { when: "asked" | "now" | "later"; askedFor: string | null; wall: string; zone: string; now?: Date }): string {
  const now = input.now ?? new Date();
  if (input.when === "later") return input.wall;
  if (input.when === "asked" && input.askedFor) return new Date(input.askedFor).getTime() - now.getTime() > 60_000 ? "at the time it asks for" : "now (the time it asked for has passed)";
  return "now";
}
