import type { AreaWords } from "@/lib/audit/words";
import { NETWORKS } from "@/lib/social/networks";

const net = (meta: Record<string, unknown>) => NETWORKS[meta.network as keyof typeof NETWORKS]?.label ?? "a social";
const targets = (n: unknown) => (typeof n === "number" ? ` to ${n} ${n === 1 ? "account" : "accounts"}` : "");

export const socialWords: AreaWords = {
  "social.account_connected": ({ meta }) => `connected ${meta.whose === "own" ? "their own" : "the company's"} ${net(meta)} ${meta.kind === "page" ? "page" : "account"}`,
  "social.account_reconnected": ({ meta }) => `reconnected a ${net(meta)} account`,
  "social.account_disconnected": ({ meta }) => (meta.by_manager ? `disconnected another person's ${net(meta)} account` : `disconnected a ${net(meta)} account`),
  "social.account_broken": ({ meta }) => `found a ${net(meta)} account no longer works (${String(meta.reason ?? "refused").replace(/_/g, " ")})`,
  "post.due_by_hand": ({ meta }) => `a post came due to be posted by hand on a ${net(meta)} account`,
  "post.posted_by_hand": ({ meta }) => `marked a post as posted by hand on a ${net(meta)} account${meta.link ? ", with its link" : ""}`,
  "social.person_place_removed": ({ meta }) => (meta.removed ? "removed the own place of a person who left at the company's posting service" : meta.by_hand ? "could not remove the own place of a person who left at the company's posting service: the managers were told" : "found no own place to remove at the company's posting service for a person who left"),
  "social.account_place_set": ({ meta }) => (meta.set ? `named where a ${net(meta)} account posts (its board or subreddit)` : `cleared where a ${net(meta)} account posts`),
  "social.client_set": ({ meta }) => `set up the ${String(meta.network)} app for ${String(meta.scope)}`,
  "social.post_alerts_changed": ({ meta }) => (Number(meta.times) ? `set authors to be told when a post reaches ${String(meta.times)} times its usual` : "turned off telling authors when a post does much better than usual"),
  "social.client_cleared": ({ meta }) => `removed the ${String(meta.network)} app for ${String(meta.scope)}`,
  "social.client_checked": ({ meta }) => `checked the ${String(meta.network)} app for ${String(meta.scope)}: ${meta.works ? "it works" : "refused"}`,
  "social.posting_times_set": ({ meta }) => `${meta.copied ? "copied posting times to" : "set the posting times of"} a ${net(meta)} account${typeof meta.count === "number" ? ` (${meta.count} a week)` : ""}`,
  "saved_words.created": ({ meta }) => `saved ${meta.kind === "hashtags" ? "a hashtag group" : "a caption"}`,
  "saved_words.updated": ({ meta }) => `changed a saved ${meta.kind === "hashtags" ? "hashtag group" : "caption"}`,
  "saved_words.deleted": ({ meta }) => `deleted a saved ${meta.kind === "hashtags" ? "hashtag group" : "caption"}`,
  "post_template.created": () => "saved a post as a template",
  "post_template.updated": () => "changed a post template",
  "post_template.deleted": () => "deleted a post template",
  "post_tag.created": () => "made a colour tag for posts",
  "post_tag.updated": () => "changed a colour tag",
  "post_tag.deleted": ({ meta }) => (typeof meta.posts === "number" && meta.posts > 0 ? `deleted a colour tag, taking it off ${meta.posts === 1 ? "1 post" : `${meta.posts} posts`}` : "deleted a colour tag"),
  "post.tagged": ({ meta }) => (meta.tags === 0 ? "took the tags off a post" : "set a post's tags"),
  "social.signature_set": ({ meta }) => `set the signature of a ${net(meta)} account`,
  "social.signature_removed": ({ meta }) => `removed the signature of a ${net(meta)} account`,
  "post.note_added": ({ meta }) => `left a note on a post${typeof meta.mentions === "number" && meta.mentions ? `, mentioning ${meta.mentions === 1 ? "one person" : `${meta.mentions} people`}` : ""}${meta.by_agent ? ", as an assistant" : ""}`,
  "post.note_edited": () => "changed a note on a post",
  "post.note_deleted": () => "deleted a note on a post",
  "post.share_asked": ({ meta }) => `asked to share a post outside the company by link${meta.by_agent ? ", as an assistant" : ""}`,
  "post.share_created": ({ meta }) => `made a link that shows a post to someone outside${typeof meta.days === "number" ? ` for ${meta.days} days` : ""}${meta.by_agent ? ", as an assistant" : ""}`,
  "post.share_released": () => "released a link that shows a post to someone outside",
  "post.share_refreshed": () => "showed a post's link the newest version",
  "post.share_revoked": ({ meta }) => (meta.waiting ? "turned down a link for a post" : "turned off a post's link"),
  "post.outside_comment": () => "received a comment from outside on a post",
  "post.comment_resolved": () => "resolved a comment from outside",
  "post.comment_reopened": () => "reopened a comment from outside",
  "post.comments_settled": ({ meta }) => `a post's first comments came to an end: ${Number(meta.sent ?? 0)} posted${meta.failed ? `, ${meta.failed} did not go` : ""}${meta.unknown ? `, ${meta.unknown} not known` : ""}${meta.not_sent ? `, ${meta.not_sent} not sent` : ""}${meta.with_post ? `, ${meta.with_post} sent with the post` : ""}`,
  "post.link_shortened": () => "shortened a post's link to a short link",
  "post.repeated": ({ meta }) => `repeated a post as ${Number(meta.times ?? 0)} dated posts${meta.asked ? ", each waiting for a person" : ""}`,
  "post.repeats_stopped": ({ meta }) => `stopped the rest of a post's repeats (${Number(meta.count ?? 0)} taken off the schedule)`,
  "post.import_read": ({ meta }) => `read a file of ${Number(meta.rows ?? 0)} posts to import`,
  "post_feed.set": ({ meta }) => {
    const what = meta.kind === "feed" ? "a feed" : "the blog";
    return meta.on ? `switched on post drafts from ${what}, for ${Number(meta.accounts ?? 0)} ${Number(meta.accounts) === 1 ? "account" : "accounts"}${meta.short_only ? ", title, link and 300 characters only" : ""}` : `switched off post drafts from ${what}`;
  },
  "post.drafted_from_feed": ({ meta }) => (meta.kind === "feed" ? "made a post draft from a feed's new entry" : "made a post draft from a new blog post"),
  "post.import_made": ({ meta }) => `made ${Number(meta.drafts ?? 0)} post drafts from a file${meta.with_stops ? `, ${meta.with_stops} needing a look` : ""}`,
  "document.uploaded": ({ meta }) => `uploaded a PDF for a post${typeof meta.pages === "number" ? ` (${meta.pages} ${meta.pages === 1 ? "page" : "pages"})` : ""}`,
  "video.uploaded": ({ meta }) => `uploaded a video to the video library${typeof meta.seconds === "number" ? ` (${meta.seconds} seconds)` : ""}`,
  "video.changed": ({ meta }) => `changed the ${[meta.name ? "name" : null, meta.alt ? "alt text" : null, meta.cover ? "cover" : null].filter(Boolean).join(" and ") || "details"} of a video in the video library`,
  "video.deleted": () => "deleted a video from the video library",
  "post.created": () => "wrote a post",
  "post.deleted": () => "deleted a draft post",
  "post.duplicated": () => "duplicated a post",
  "post.asked": ({ meta }) => (meta.at ? `asked for a post to be scheduled${targets(meta.targets)}; it waits for a person` : `asked for a post to be published${targets(meta.targets)}; it waits for a person`),
  // A release, before anything reached a network: what went is the post's own entry ("post.published").
  "post.released": ({ meta }) =>
    meta.again
      ? `released a post again,${targets(meta.targets)} it did not reach${meta.by_agent ? ", as an agent, with no person looking first" : ""}`
      : `released a post to go now,${targets(meta.targets)}${meta.by_agent ? ", as an agent, with no person looking first" : ""}`,
  "post.queued": ({ meta }) => `added a post to the queue${targets(meta.targets)}${meta.by_agent ? ", as an agent, with no person looking first" : ""}`,
  "post.queue_asked": ({ meta }) => `asked for a post to go at the next free posting time${targets(meta.targets)}; it waits for a person`,
  "post.scheduled": ({ meta }) => `scheduled a post${targets(meta.targets)}${meta.by_agent ? ", as an agent, with no person looking first" : ""}`,
  "post.approved": () => "released a post an assistant asked to publish",
  "post.moved": () => "moved a scheduled post to another time",
  "post.unscheduled": ({ meta }) =>
    meta.reason === "words_withdrawn"
      ? "took a post off the schedule: a customer withdrew the words it quotes"
      : meta.reason === "words_erased"
        ? "made a post a draft again: the customer whose words it quotes was erased"
        : "took a post off the schedule",
  "post.sent_back": () => "sent back a post an assistant asked to publish, with a reason",
  "post.published": ({ meta }) =>
    `a post went out: ${Number(meta.published ?? 0)} published${meta.failed ? `, ${meta.failed} did not go` : ""}${meta.unknown ? `, ${meta.unknown} not known` : ""}${meta.skipped ? `, ${meta.skipped} left out` : ""}`,
  "post.target_resolved": ({ meta }) => `said whether a post reached ${net(meta)}: ${meta.outcome === "published" ? "it is there" : "it is not there"}`,
};
