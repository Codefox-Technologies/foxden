import "server-only";
import { productPeopleProfiles, type ProductPeopleEnv } from "@codefox/shared/contracts/people-profile.ts";

/**
 * For showing only: nothing here decides who may sign in or what they may do, and nothing writes to `users`.
 * Never throws. Answers come from memory; only a cold process waits, once, for two seconds.
 */
export const { accountFace, personProfile } = productPeopleProfiles(
  "recall",
  () => process.env as ProductPeopleEnv,
);
