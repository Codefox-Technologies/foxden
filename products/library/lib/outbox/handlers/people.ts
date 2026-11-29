/**
 * Foxden Admin as the master for people (`PEOPLE_MANAGED_BY=admin`, lib/people/from-admin.ts) in the
 * delivery lane: every few minutes, each person's role brought to what Admin's live grant names, and a
 * person Library switched off switched back on by a grant given since. It reads the access feed Library
 * already folds, never asks Admin anything, and does nothing while Library manages its own people.
 */
import { syncPeopleFromAdmin } from "@/lib/people/from-admin";
import type { DeliveryHandlers } from "../jobs";

/** As often as Fennec's fold: a role Admin changes reaches the row within this, or at the person's next sign-in. */
export const PEOPLE_FOLD_EVERY_MS = 5 * 60_000;

export const jobs: DeliveryHandlers["jobs"] = {};
export const periodic: DeliveryHandlers["periodic"] = [
  {
    name: "people-from-admin",
    everyMs: PEOPLE_FOLD_EVERY_MS,
    run: async (db) => {
      const { changed, refused, reactivated } = await syncPeopleFromAdmin(db);
      if (changed || refused || reactivated) console.log(`[deliver] people-from-admin: ${changed} role(s) changed, ${refused} kept, ${reactivated} switched back on`);
    },
  },
];
