import type { AppId } from "@codefox/shared/contracts/events.ts";

/**
 * Library's id in the suite's contracts (`APP_IDS`): the audience Foxden Admin's sign-in assertions
 * name, the app the access feed is read for and a member invitation is signed for, and the `source` on
 * a bug report. Permanent: it stays `library` when the species is chosen, as `communications` and
 * `management` did. Each paired feature is still off until its own variables are set.
 */
export const LIBRARY_APP_ID = "library" satisfies AppId;
