/**
 * The notice lane (design §9): kinds `library.deliver.notice.<what>`, each a fan-out from
 * one event to the people it tells, run in the delivery lane rather than in the write that caused it, so a
 * write never waits on working out who is told. Each kind is handed to its file in lib/notifications/fanout/,
 * which tells people through `notify()`; a mail that follows is then an `email` delivery of its own.
 * Enqueue one with `enqueueDelivery(tx, "library.deliver.notice.<what>", payload, { idempotencyKey })` in the
 * write's transaction.
 *
 * It also consumes the write path's own events (`CONSUMED_EVENTS`, ../jobs.ts): a new
 * version is the watch fan-out's (and its authors start watching), then the text mentions' (whoever it newly
 * mentions is told), a clash and a save refused in clash the
 * clash fan-out's, a credential found the credential fan-out's. 0033 marked every event waiting before it
 * done, so nothing old is announced.
 *
 * Its periodic tasks: the digest, every 5 minutes, finding whose hour has come (lib/notifications/digest.ts), with
 * the summary of what waits for each reviewer just before it (lib/waiting/summary.ts), so a summary due at the digest's
 * hour is in that digest; and the inbox's retention sweep, hourly (lib/notifications/sweep.ts).
 */
import * as clash from "@/lib/notifications/fanout/clash";
import * as credential from "@/lib/notifications/fanout/credential";
import * as mention from "@/lib/notifications/fanout/mention";
import * as proposal from "@/lib/notifications/fanout/proposal";
import * as reply from "@/lib/notifications/fanout/reply";
import * as share from "@/lib/notifications/fanout/share";
import * as textMention from "@/lib/notifications/fanout/text-mention";
import * as watch from "@/lib/notifications/fanout/watch";
import { togetherSettings } from "@/lib/config/env";
import { queueDigests } from "@/lib/notifications/digest";
import { sweepNotices } from "@/lib/notifications/sweep";
import { queueWaitingSummaries } from "@/lib/waiting/summary";
import type { DeliveryHandlers, DeliveryJob } from "../jobs";

/** A new version: its watchers, then the people it newly mentions. Each is safe to run again. */
export const versionCreated: DeliveryJob = async (payload, ctx) => {
  await watch.fanOut(payload, ctx);
  await textMention.fanOut(payload, ctx);
};

export const jobs: DeliveryHandlers["jobs"] = {
  "library.deliver.notice.mention": mention.fanOut,
  "library.deliver.notice.reply": reply.fanOut,
  "library.deliver.notice.proposal": proposal.fanOut,
  "library.deliver.notice.watch": watch.fanOut,
  "library.deliver.notice.clash": clash.fanOut,
  "library.deliver.notice.share": share.fanOut,
  "library.deliver.notice.credential": credential.fanOut,
  "library.version.created": versionCreated,
  "library.clash.opened": clash.fanOut,
  "library.clash.unsaved": clash.fanOut,
  "library.credential.flagged": credential.fanOut,
};

export const periodic: DeliveryHandlers["periodic"] = [
  {
    name: "notice-digest",
    everyMs: 5 * 60_000,
    run: async (db) => {
      // The summary goes first so a summary due at the digest's hour is in that digest, but it never stands in the
      // digest's way: a failure here is logged, and every digest still goes.
      try {
        await queueWaitingSummaries(db);
      } catch (err) {
        console.error("[notices] the summary of what waits failed; the digests still run", err);
      }
      await queueDigests(db);
    },
  },
  { name: "notice-sweep", everyMs: 3_600_000, run: async (db) => void (await sweepNotices(db, { retentionDays: togetherSettings().inboxRetentionDays })) },
];
