/**
 * What the Overview's widgets share with the Overview's skeleton (Corwin),
 * so the skeleton lays out Outreach's tiles on the same grid and
 * draws the same notes, wrapping them as the page does at every width.
 * Client-safe: the skeleton is a client component.
 */

/**
 * The Outreach tile grid's columns from 640px and from 1536px, and what the
 * last tile spans, for each count of tiles (two columns below 640px; one to
 * three since a card's Configure panel can hide any), so no
 * row ends in a hole whatever is ticked.
 */
export const OUTREACH_GRID: Record<number, [string, string]> = {
  1: ["sm:grid-cols-1", "col-span-2 sm:col-span-1"], 2: ["sm:grid-cols-2", ""], 3: ["sm:grid-cols-3", "last:col-span-2 sm:last:col-span-1"],
  4: ["sm:grid-cols-4", ""], 5: ["sm:grid-cols-3 2xl:grid-cols-5", "last:col-span-2 2xl:last:col-span-1"], 6: ["sm:grid-cols-3 2xl:grid-cols-6", ""],
  7: ["sm:grid-cols-4 2xl:grid-cols-7", "last:col-span-2 2xl:last:col-span-1"], 8: ["sm:grid-cols-4 2xl:grid-cols-8", ""],
  9: ["sm:grid-cols-3 2xl:grid-cols-9", "last:col-span-2 sm:last:col-span-1"],
};

/** Under Every touch, by side: what each side means, and what People approached and the chart count. */
export const touchesNote = (unit: "day" | "week", counted: string) =>
  `Outreach: a lead before the stage where pipeline starts (parked and disqualified leads too). Pipeline: that stage onwards, or on an opportunity. Unattributed: a number that is nobody's (a mobile, direct, HQ or company line), or a person with no lead yet. Only outreach feeds the numbers above. People approached and outreach per ${unit} count ${counted} (Settings, Options).`;

export const MEETINGS_NOTE =
  "Meetings to sit is every meeting dated in these dates, by the day it sits, not the day it was booked: a meeting booked today for three months ahead counts in three months, and today under Outreach, Meetings booked. A meeting counts once however many people are in it, and a rescheduled one on its new date. Sat and no-shows are of those meetings; a no-show is one that did not happen, cancelled included. Show rate is sat out of the meetings with an outcome (sat or did not happen): one not marked yet, or still to come, is left out until somebody records it, so the rate never counts a meeting as missed that may have sat. Each figure is set against the same working days before, counted the same way, Saturdays, Sundays and public holidays left out: this month against as many working days from the first of last month, this week against last week's, today against the working day before, a custom range against as many working days just before it. Meetings to sit is set against all of those days; sat, no-shows and the show rate against them up to the same point as now, so a week half gone is not set against a whole one.";

export const BOOKED_NOTE =
  "Meetings booked counts every meeting booked in these dates, by the day it was booked, whenever it sits. It is the pipeline's when, at booking, the person was already on an open opportunity or had another meeting still due, and outreach's otherwise, so a lead booked again after a meeting fell through is outreach; no lead yet means the person had no lead when it was booked; a reschedule is the same meeting, not a new booking. Booked per dial and per answered call count the outreach bookings only, over outreach calls.";
