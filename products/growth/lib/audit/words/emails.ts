import type { AreaWords } from "@/lib/audit/words";

const tested = (what: unknown) => (what === "body" ? "the email itself" : what === "sender" ? "who it comes from" : "the subject");
const versions = (n: unknown) => (n === 3 ? "three versions" : "two versions");

export const emailsWords: AreaWords = {
  // The `campaign.subject_test_*` keys stay worded for their old rows.
  "campaign.test_set": ({ meta }) => `set an email to test ${tested(meta.what)} in ${versions(meta.versions)}`,
  "campaign.test_removed": () => "took a test off an email",
  "campaign.test_groups_sent": () => "sent every version of an email's test to its test group",
  "campaign.test_decided": ({ meta }) =>
    meta.decision === "person" ? `picked version ${String(meta.winner ?? "a").toUpperCase()} for the rest of an email` : `chose version ${String(meta.winner ?? "a").toUpperCase()} for the rest of an email, from its clicks`,
  "archive.turned_on": () => "turned a topic's public archive on",
  "archive.turned_off": () => "turned a topic's public archive off",
  "archive.changed": () => "changed a topic's public archive",
  "campaign.archive_choice": ({ meta }) => (meta.show ? "chose to show an email in the public archive once it has gone" : "chose not to show an email in the public archive"),
  "archive_entry.shown": ({ meta }) => (meta.released ? "showed a sent email in the public archive, as its release chose" : "showed a sent email in the public archive"),
  "archive_entry.hidden": () => "took an email out of the public archive",
  "archive_entry.asked": () => "asked to show a sent email in the public archive",
  "archive_entry.released": () => "showed an email in the public archive, as asked",
  "archive_entry.sent_back": () => "sent back an ask to show an email in the public archive",
  "archive_entry.taken_down": () => "took an email out of the public archive: it held a customer's withdrawn words",
  "email_feed.created": ({ meta }) => (meta.source === "blog" ? "made a feed from the blog that makes draft emails" : "made a feed from a feed's address that makes draft emails"),
  "email_feed.changed": () => "changed a feed",
  "email_feed.paused": () => "paused a feed",
  "email_feed.resumed": () => "resumed a feed",
  "email_feed.archived": () => "archived a feed",
  "email_feed.drafted": () => "made a draft email from a feed",
  "email_feed.failing": () => "found a feed failing: it keeps trying every hour",
};
