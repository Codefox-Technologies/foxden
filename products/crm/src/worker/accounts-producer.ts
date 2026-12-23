import { features } from "@/config/env";
import { db } from "@/db/client";
import { passwordIsTheDoor } from "@/modules/auth/onboarding";
import { flushAccounts, noteEveryAccount, pruneAccountChanges } from "@/modules/library/accounts";
import { libraryPairIssue } from "@/modules/library/pair";
import { sleep } from "./sleep";

/**
 * Tells Library who works on each account, on a loop of its own so a Library that is down never holds a
 * job up. Quick, because the person just given a client opens its space next. Untaken notes are kept, one
 * per company. Nobody is named where a password is Fennec's only door: an address there is not proved to
 * be the person's. Library is still told of each account with nobody on it, so a right given earlier ends.
 */
const TICK_MS = 3_000;
const RETRY_MS = 60_000;
const PRUNE_MS = 60 * 60_000;
/** All of it again when the worker starts and once a day (`noteEveryAccount`). */
const AGAIN_MS = 24 * 60 * 60_000;

export async function startAccountsProducer(signal: AbortSignal): Promise<void> {
  const tells = features.libraryPair() && !libraryPairIssue();
  let again = 0;
  let refused = "";
  while (!signal.aborted) {
    let wait = tells ? TICK_MS : PRUNE_MS;
    try {
      if (!tells) await pruneAccountChanges(db);
      else {
        if (Date.now() >= again) {
          await noteEveryAccount(db);
          again = Date.now() + AGAIN_MS;
        }
        if ((await flushAccounts(db, undefined, { nameNobody: passwordIsTheDoor() })) > 0) {
          wait = 0;
          refused = "";
        }
      }
    } catch (err) {
      const why = err instanceof Error ? err.message : "unknown";
      if (why !== refused) console.warn(`[library-accounts] not told yet: ${why}`);
      refused = why;
      wait = RETRY_MS;
      await pruneAccountChanges(db).catch(() => {});
    }
    await sleep(wait, signal);
  }
}
