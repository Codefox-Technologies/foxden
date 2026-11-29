import { recordAdminEvent } from "@/lib/auth/agents";
import type { DbOrTx } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema";
import type { LibraryFilingFrom } from "./filing-from";

/**
 * What a NEW install starts with, so that it connects by itself (product owner: "I want the default
 * to be automatic across the suite so that everything feels seamlessly connected"): signed documents that belong
 * to a room or a deal are filed in Vulpes Library. A manager switches it off where it was always chosen
 * (Settings, "File signed documents in Vulpes Library"), and that screen says who then reads a filed copy.
 *
 * - **Only for an install made now.** Called once, in the transaction that makes the install's first person
 *   (`lib/auth/bootstrap.ts` on the password first boot, `lib/auth/sso.ts` on the sign-in one), and written as
 *   the install's own settings row, exactly as a manager's save would leave it. It is not a reader's default:
 *   the columns' defaults are what they were (`library_filing` empty, `library_filing_from` 'all'), so an install
 *   that exists reads as it did, whether or not it has a settings row yet. No migration writes this.
 * - **Never over a choice already there.** If the settings row exists (something read the settings before the
 *   first person arrived), it is left as it is.
 * - **Does nothing until Library is paired** (`lib/library/filing.ts` reads the pairing each time), and never
 *   files a private or practice document.
 * - **Recorded as the system's**: `library_filing.set` with no actor and `firstSetup: true`.
 */
export const NEW_INSTALL_FILING = { kinds: ["signed"] as ["signed"], from: "products" as LibraryFilingFrom };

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
