import type { AreaJob } from "@/lib/jobs/area";
import { getDb } from "@/lib/db/client";
import { enqueueAccountChecksOnBoot, runAccountChecks } from "./checks";
import { enqueueAudienceOnBoot, runReadAudience } from "./audience";
import { runReadFigures } from "./figures";
import { runPostPublish, runVideoLine } from "./publish";
import { runPostComment } from "./first-comment";
import { runBlogDraft, runFeedDraft, runReadFeed, type FeedEntryForDraft } from "./feed-drafts";
import { enqueueSocialTickOnBoot, runSocialTick } from "./tick";

export const socialJobs: readonly AreaJob[] = [
  { kind: "post.publish", run: async (payload) => void (await runPostPublish(getDb(), String(payload.postId))) },
  // Run by the worker's video lane only (`VIDEO_KINDS`), one line at a time.
  { kind: "post.publish_video", run: async (payload) => void (await runVideoLine(getDb(), String(payload.postId), String(payload.accountId))) },
  { kind: "social.tick", run: async (_payload, job) => void (await runSocialTick(getDb(), job.id)), boot: (db) => enqueueSocialTickOnBoot(db) },
  { kind: "social.read_figures", run: async (payload) => void (await runReadFigures(getDb(), String(payload.accountId))) },
  { kind: "post.comment", run: async (payload) => void (await runPostComment(getDb(), String(payload.postId), String(payload.accountId))) },
  { kind: "social.blog_draft", run: async (payload) => void (await runBlogDraft(getDb(), String(payload.blogPostId))) },
  { kind: "social.feed_draft", run: async (payload) => void (await runFeedDraft(getDb(), String(payload.postFeedId), payload.entry as FeedEntryForDraft)) },
  { kind: "social.read_feed", run: async (payload) => void (await runReadFeed(getDb(), String(payload.postFeedId))) },
  { kind: "social.check_accounts", run: async (_payload, job) => void (await runAccountChecks(getDb(), job.id)), boot: (db) => enqueueAccountChecksOnBoot(db) },
  { kind: "social.read_audience", run: async (_payload, job) => void (await runReadAudience(getDb(), job.id)), boot: (db) => enqueueAudienceOnBoot(db) },
  { kind: "social.by_hand_mail", run: async (payload) => void (await (await import("./by-hand")).runByHandMail(getDb(), String(payload.postId), String(payload.accountId))) },
];
