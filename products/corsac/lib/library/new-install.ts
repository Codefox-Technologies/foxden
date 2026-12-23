import { recordAdminEvent } from "@/lib/auth/agents";
import type { DbOrTx } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema";
import type { LibraryFilingFrom } from "./filing-from";

/**
 * Called once, in the transaction that makes the install's first person, and written as the settings row a
 * manager's save would leave. It is not a column default, so an existing install reads as it did. A settings
 * row already there is left as it is. Recorded with no actor and `firstSetup: true`.
 */
const NEW_INSTALL_FILING = { kinds: ["signed"] as ["signed"], from: "products" as LibraryFilingFrom };

export async function seedNewInstall(tx: DbOrTx): Promise<void> {
  const made = await tx
    .insert(instanceSettings)
    .values({ id: "default", libraryFiling: NEW_INSTALL_FILING.kinds, libraryFilingFrom: NEW_INSTALL_FILING.from })
    .onConflictDoNothing()
    .returning({ id: instanceSettings.id });
  if (made.length === 0) return;
  await recordAdminEvent(tx, {
    actorUserId: null,
    action: "library_filing.set",
    subjectId: "instance_settings",
    detail: { from: [], to: NEW_INSTALL_FILING.kinds, documentsTo: NEW_INSTALL_FILING.from, firstSetup: true },
  });
}
