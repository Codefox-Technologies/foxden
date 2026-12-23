import type { SuppressionHooks } from "@/lib/audience/suppression-hooks";
import { addressesSuppressed } from "./people";

/**
 * `growth.contact.suppressed`, once per address newly on the list, in the same transaction. An erase puts the address
 * on first and then deletes the contact, so that post goes with them.
 */
export const outgoingEventsSuppressionHooks: SuppressionHooks = {
  suppressed: (dbx, entries) => addressesSuppressed(dbx, entries),
};
