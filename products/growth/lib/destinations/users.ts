import type { DbOrTx } from "@/lib/db/client";
import type { DestinationSource } from "@/lib/db/schema/destinations";
import { journeysDestinationUse } from "@/lib/journeys/destination-use";
import { outgoingEventsDestinationUse } from "@/lib/outgoing-events/destination-use";
import { reportsDestinationUse, websiteAlertsDestinationUse } from "@/lib/analytics/destination-use";
import { surveysDestinationUse } from "@/lib/feedback/destination-use";
import { signupsDestinationUse } from "@/lib/forms/destination-use";

/** A new user is a new `source` value (the table's check names each) and one line here. */
export interface DestinationUse {
  destinationId: string;
  label: string;
  href: string;
}

export interface DestinationUser {
  usedBy(dbx: DbOrTx, destinationIds: readonly string[]): Promise<readonly DestinationUse[]>;
  /** A live journey names it, for one; or null. */
  removeRefusal(dbx: DbOrTx, destinationId: string): Promise<string | null>;
}

/** What posts now: "alert" and "watching" are only on old posts' rows, from listening's alerts and watched pages. */
export type PostingSource = Exclude<DestinationSource, "test" | "alert" | "watching">;

export const DESTINATION_USERS: Readonly<Record<PostingSource, DestinationUser>> = {
  journey: journeysDestinationUse,
  event: outgoingEventsDestinationUse,
  report: reportsDestinationUse,
  website_alert: websiteAlertsDestinationUse,
  survey: surveysDestinationUse,
  signup: signupsDestinationUse,
};

export async function usesOf(dbx: DbOrTx, ids: readonly string[]): Promise<Map<string, DestinationUse[]>> {
  const out = new Map<string, DestinationUse[]>(ids.map((id) => [id, []]));
  if (ids.length === 0) return out;
  for (const user of Object.values(DESTINATION_USERS)) for (const use of await user.usedBy(dbx, ids)) out.get(use.destinationId)?.push(use);
  return out;
}

/** The first reason a user gives for keeping this destination, or null. */
export async function removeRefusalOf(dbx: DbOrTx, id: string): Promise<string | null> {
  for (const user of Object.values(DESTINATION_USERS)) {
    const why = await user.removeRefusal(dbx, id);
    if (why) return why;
  }
  return null;
}
