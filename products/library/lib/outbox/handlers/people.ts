/** It reads the access feed Library already folds and never asks Admin anything. */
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
