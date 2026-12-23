import type { AreaWords } from "@/lib/audit/words";

/** Only ids, counts and source or network ids reach these words: never what someone wrote, a name or a handle. */
const plural = (n: unknown, one: string, many: string) => (typeof n === "number" && n !== 1 ? `${n} ${many}` : `a ${one}`);
const fields = (meta: Record<string, unknown>) => String(meta.fields ?? "").split(",").filter(Boolean).map((f) => f.replace(/_/g, " ")).join(", ");

const SOURCE_NAMES: Readonly<Record<string, string>> = { hacker_news: "Hacker News", news: "the news", feeds: "the feeds", bluesky: "Bluesky", mastodon: "Mastodon", reddit: "Reddit" };

const NETWORK_NAMES: Readonly<Record<string, string>> = { bluesky: "Bluesky", mastodon: "Mastodon", linkedin: "LinkedIn", facebook: "Facebook", instagram: "Instagram" };

export const listeningWords: AreaWords = {
  "listening.watch_created": ({ meta }) => `added ${meta.kind === "company" ? "the company" : meta.kind === "rival" ? "a rival" : meta.kind === "topic" ? "a topic" : "a product"} to the watch list, with ${plural(meta.words, "word", "words")}`,
  "listening.watch_changed": ({ meta }) => `changed a watch item${fields(meta) ? ` (${fields(meta)})` : ""}`,
  "listening.watch_state": ({ meta }) => (meta.state === "paused" ? "paused a watch item" : meta.state === "archived" ? "archived a watch item" : "turned a watch item back on"),
  "listening.settings_changed": ({ meta }) => `changed listening's settings${fields(meta) ? ` (${fields(meta)})` : ""}`,
  "inbox.forgotten_removed": () => "took an author off the forgotten list: their posts are collected again",

  "listening.followed": ({ meta }) => `followed a public conversation for ${plural(meta.days, "day", "days")}`,
  "listening.unfollowed": () => "stopped following a public conversation",
  "listening.source_changed": ({ meta }) => `turned ${SOURCE_NAMES[String(meta.source)] ?? "a source"} ${meta.on ? "on" : "off"} for listening`,
  "listening.feed_added": ({ meta }) => (meta.turned_on ? "added a feed to listening, and turned the feeds on" : "added a feed to listening"),
  "listening.feed_removed": () => "removed a feed from listening",
  "listening.source_set_up": ({ meta }) =>
    meta.removed ? `removed the key for ${SOURCE_NAMES[String(meta.source)] ?? "a listening source"}` :
    `set up ${SOURCE_NAMES[String(meta.source)] ?? "a source"} for listening${typeof meta.servers === "number" ? ` (${meta.servers} ${meta.servers === 1 ? "server" : "servers"})` : ""}${typeof meta.subreddits === "number" ? ` (${meta.subreddits ? `${meta.subreddits} ${meta.subreddits === 1 ? "subreddit" : "subreddits"}` : "all of Reddit"})` : ""}${meta.turned_on ? ", and turned it on" : ""}`,
  "listening.provider_added": ({ meta }) => `plugged in a data provider for listening${meta.sends_to_ai ? ", whose data may go to the AI" : ""}`,
  "listening.provider_removed": () => "removed a data provider from listening: its door refuses from now on",

  "alert.rule_created": ({ meta }) => `added an alert rule (${meta.kind === "spike" ? "a spike" : meta.kind === "unhappy" ? "an unhappy mention" : meta.kind === "rival" ? "a rival named" : "waiting too long"})`,
  "alert.rule_changed": ({ meta }) => (fields(meta) === "on" ? `switched an alert rule ${meta.on ? "on" : "off"}` : `changed an alert rule${fields(meta) ? ` (${fields(meta)})` : ""}`),
  "alert.rule_deleted": () => "deleted an alert rule",

  "inbox.answered_by_hand": () => "recorded a reply made by hand and marked the item done",
  "inbox.assigned": ({ meta }) => (meta.nobody ? "gave an inbox item to nobody" : meta.self ? "took an inbox item" : "gave an inbox item to someone"),
  "inbox.status": ({ meta }) => (meta.status === "done" ? "marked an inbox item done" : meta.status === "dismissed" ? "put an inbox item aside as not for us" : "opened an inbox item again"),
  "inbox.moved_in": () => "moved a heard mention into the inbox",
  "inbox.mood_set": ({ meta }) => `set a mention's mood${typeof meta.mood === "string" ? ` (${meta.mood === "off_topic" ? "not about us" : meta.mood})` : ""}`,
  "listening.own_reading": ({ meta }) => `${meta.on ? "switched on" : "switched off"} reading a company account's comments and mentions${typeof meta.network === "string" ? ` (${meta.network})` : ""}`,
  "inbox.author_forgotten": ({ meta }) => `forgot an author${typeof meta.deleted === "number" ? `, deleting ${plural(meta.deleted, "mention", "mentions")} heard from them` : ""}: their posts are never collected again`,
  "reply.drafted": ({ meta }) => `wrote a draft answer${typeof meta.network === "string" ? ` on ${NETWORK_NAMES[meta.network] ?? meta.network}` : ""}`,
  "reply.changed": ({ meta }) => (meta.out_of_waiting ? "changed an answer that waited for a person, taking it back to a draft" : "changed a draft answer"),
  "reply.asked": ({ meta }) => `asked a person to send an answer${typeof meta.network === "string" ? ` on ${NETWORK_NAMES[meta.network] ?? meta.network}` : ""}`,
  "reply.released": ({ meta }) => `${meta.asked ? "let an answer that waited go" : "sent an answer"}${typeof meta.network === "string" ? ` on ${NETWORK_NAMES[meta.network] ?? meta.network}` : ""}`,
  "reply.sent_back": () => "sent an answer back to whoever asked, with a reason",
  "reply.taken_back": () => "took back an answer that waited for a person",
  "reply.deleted": () => "deleted a draft answer",
  "reply.sent": ({ meta }) => `an answer went${typeof meta.network === "string" ? ` on ${NETWORK_NAMES[meta.network] ?? meta.network}` : ""}`,
  "reply.failed": ({ meta }) => `an answer${typeof meta.network === "string" ? ` on ${NETWORK_NAMES[meta.network] ?? meta.network}` : ""} ${meta.kind === "cannot_tell" || meta.kind === "other_route" || meta.kind === "service_pending" ? "may have gone: nobody can tell" : "did not go"}`,
  "reply.resolved": ({ meta }) => (meta.outcome === "sent" ? "said an answer of unknown fate is there" : "said an answer of unknown fate did not go"),
  "inbox.lead_made": ({ meta }) =>
    meta.joined === true ? "added a mention to the open lead Fennec already had for that person" : meta.created === false ? "linked a mention to the lead Fennec already had for it" : "made a lead in Fennec from a mention",
  "inbox.contact_noted": ({ meta }) => (meta.created === false ? "linked a mention to the note Fennec already had for it" : "noted a mention on a contact in Fennec"),
  "inbox.handed_to_support": ({ meta }) => (meta.created === false ? "linked a mention to the conversation support already had for it" : "handed a mention to support in Culpeo"),
  "inbox.quote_marked": ({ meta }) => (meta.on ? "marked a mention to quote, with a link, in studio drafts" : "took the quote mark off a mention"),
  "inbox.idea_saved": ({ meta }) => (meta.cleared ? "took an inbox item off the studio's ideas" : meta.again ? "changed an idea for the studio" : "kept an inbox item as an idea for the studio"),

};
