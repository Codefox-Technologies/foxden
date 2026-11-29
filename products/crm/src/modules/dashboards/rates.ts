import type { ReportFilter, ReportQueryInput } from "@/modules/reporting/report-query";

/**
 * The rates the builder names (Bastian: "compare connection and
 * meeting conversion rates"): each is a report whose measure is a rate, the
 * share of its records that match. Pure, so the builder, the gallery, the
 * templates and the MCP catalogue read one list. Grouped by rep, by source or
 * by week, rates sit side by side; over a date with a bucket, a rate is a line.
 *
 * A reply rate is not here: a synced Gmail message says it was received, not
 * which message it answers, so Fennec cannot tell a reply from any other
 * email (`sent-emails.ts` reads only the direction).
 */
export interface RatePreset {
  key: string;
  title: string;
  /** What it divides, in a sentence. */
  description: string;
  object: ReportQueryInput["object"];
  /** Which records the rate is out of. */
  filters?: ReportFilter[];
  /** Which of them count as a match. */
  match: ReportFilter[];
  /** The date its period is counted on. */
  dateField: string;
}

export const RATE_PRESETS: readonly RatePreset[] = [
  {
    key: "connect_rate",
    title: "Connect rate",
    description: "Outreach calls answered (a conversation) out of the outreach calls made, as the Overview counts them.",
    object: "call",
    filters: [
      { field: "direction", op: "is", value: "outbound" },
      { field: "side", op: "is", value: "outreach" },
    ],
    match: [{ field: "connected", op: "is", value: true }],
    dateField: "startedAt",
  },
  {
    key: "meeting_show_rate",
    title: "Meeting show rate",
    description: "Of the leads whose first meeting was booked in the dates, the share whose meeting has been held.",
    object: "lead",
    filters: [{ field: "meetingBooked", op: "is", value: true }],
    match: [{ field: "meetingHeld", op: "is", value: true }],
    dateField: "meetingBookedAt",
  },
  {
    key: "win_rate",
    title: "Win rate",
    description: "Opportunities won out of those closed, won or lost, in the dates.",
    object: "deal",
    filters: [{ field: "status", op: "is_any_of", value: ["won", "lost"] }],
    match: [{ field: "status", op: "is", value: "won" }],
    dateField: "closedAt",
  },
  {
    key: "lead_to_meeting",
    title: "Lead to meeting",
    description: "Of the leads received in the dates and contacted, the share that got a meeting booked.",
    object: "lead",
    filters: [{ field: "contacted", op: "is", value: true }],
    match: [{ field: "meetingBooked", op: "is", value: true }],
    dateField: "createdAt",
  },
];

export function ratePreset(key: string): RatePreset | undefined {
  return RATE_PRESETS.find((r) => r.key === key);
}

/** A rate preset as a report query: in the period on its date, grouped as asked. */
export function rateQuery(
  rate: RatePreset,
  groupBy?: NonNullable<ReportQueryInput["groupBy"]>,
): ReportQueryInput {
  return {
    object: rate.object,
    measure: { fn: "rate", match: rate.match },
    ...(groupBy ? { groupBy } : {}),
    ...(rate.filters ? { filters: rate.filters } : {}),
    dateRange: { field: rate.dateField, preset: "this_month" },
  };
}
