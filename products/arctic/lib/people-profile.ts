import "server-only";
import { productPeopleProfiles, type ProductPeopleEnv } from "@codefox/shared/contracts/people-profile.ts";

/**
 * Each person's name and photo, as Codefox Admin holds them (`packages/shared/src/contracts/people-profile.ts`).
 *
 * With Admin connected (the feed pair `lib/admin-feed.ts` reads) the rail's account block shows Admin's name and
 * photo and leads to Admin's profile page. Running alone, Arctic shows what it stored at sign-in, as it always did.
 * For showing only: nothing here decides who may sign in or what they may do, and nothing writes to `users`.
 *
 * Never throws, and Admin is on no request's path: answers come from memory, and only a cold process waits, once,
 * for two seconds.
 */
export const { accountFace, personProfile, profileUrl } = productPeopleProfiles(
  "recall",
  () => process.env as ProductPeopleEnv,
);
