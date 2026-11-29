/**
 * Settings → Workspace's Working hours sentence, naming only what this instance
 * has. It named missed-call, document-view and signed-paper pop-ups, sequence
 * steps and prepared paper on an instance with no CloudTalk, no Corsac and no
 * sequences. With all of them on, as on production, it is the sentence it
 * always was. Its own module so it is testable without rendering the page, the
 * same reason as dashboard/targets.ts.
 */
export function workingHoursText(has: {
  /** The sequences module. */
  sequences: boolean;
  /** CloudTalk's webhook, which is what reports a missed call. */
  missedCalls: boolean;
  /** Corsac's activity feed. */
  documentViews: boolean;
  /** The closing paper's word (its kind's own, "SOW" on Codefox's) where Corsac's signing rail or its paper sync can record one signed; false where neither can. */
  signedPaper: string | false;
  /** Corsac's paper sync. */
  preparedPaper: boolean;
}): string {
  const list = new Intl.ListFormat("en-GB");
  const popUps = [
    has.missedCalls && "missed-call",
    has.documentViews && "document-view",
    // One word joins with a hyphen ("signed-SOW"), several with a space ("signed closing paper").
    has.signedPaper && (has.signedPaper.includes(" ") ? `signed ${has.signedPaper}` : `signed-${has.signedPaper}`),
  ].filter((word) => word !== false);
  const timed = [
    has.sequences && "Sequence steps send inside it",
    popUps.length > 0 && `${list.format(popUps)} pop-ups outside it wait for the next opening`,
    `the morning task digest goes out an hour before its start, at 00:00 for a start before 01:00 (${popUps.length > 0 ? "other " : ""}pop-ups ring when they happen)`,
  ].filter((clause) => clause !== false);
  const dueAtClose = [
    has.missedCalls && "Missed calls",
    has.preparedPaper && "prepared agreements",
    "the first-response SLA",
  ].filter((thing) => thing !== false);
  const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  return [
    "When that working day opens and closes, on the working days except public holidays.",
    `${sentence(timed.length > 1 ? `${timed.slice(0, -1).join(", ")}, and ${timed.at(-1)}` : timed[0]!)}.`,
    `${sentence(list.format(dueAtClose))} ${dueAtClose.length > 1 ? "fall" : "falls"} due at its close.`,
  ].join(" ");
}

export const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * The working week in words, Monday first as every week reads: "Mon–Fri",
 * "Sun–Thu" for a run of three or more (a run may wrap past Sunday), else the
 * days listed ("Mon, Wed, Fri"). Weekday numbers are 0 Sunday … 6 Saturday.
 */
export function weekInWords(days: readonly number[]): string {
  const set = new Set(days);
  if (set.size === 7) return "Every day";
  // A run starts on a working day whose day before is off; with one such, the week is one run.
  const starts = [...set].filter((d) => !set.has((d + 6) % 7));
  if (starts.length === 1 && set.size >= 3) {
    const first = starts[0]!;
    return `${SHORT_DAYS[first]}–${SHORT_DAYS[(first + set.size - 1) % 7]}`;
  }
  return [1, 2, 3, 4, 5, 6, 0].filter((d) => set.has(d)).map((d) => SHORT_DAYS[d]).join(", ");
}
