/** "New York time" for America/New_York; UTC stays UTC. */
export function zoneWords(tz: string): string {
  if (tz === "UTC" || tz === "Etc/UTC") return "in UTC";
  return `${tz.split("/").pop()!.replace(/_/g, " ")} time`;
}

/** The journey's own zone, never its raw id. */
export function JourneyTimesIn({ tz }: { tz: string }) {
  return <p className="growth-muted growth-jn-footnote">Times are {zoneWords(tz)}.</p>;
}
