/**
 * The suite's one inbox. Its own verbs read and write it (lib/notifications/inbox.ts); these are for the
 * schema test and the few places that look a notice up by its group key.
 */

export { inboxNotices } from "@codefox/shared/db/chassis-schema.ts";

export { inboxChoices } from "@codefox/shared/db/chassis-schema.ts";
