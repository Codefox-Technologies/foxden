/** The summary of what waits for each reviewer must run just before the daily digest is taken. */
import * as clash from "@/lib/notifications/fanout/clash";
import * as credential from "@/lib/notifications/fanout/credential";
import * as mention from "@/lib/notifications/fanout/mention";
import * as proposal from "@/lib/notifications/fanout/proposal";
import * as reply from "@/lib/notifications/fanout/reply";
import * as share from "@/lib/notifications/fanout/share";
import * as textMention from "@/lib/notifications/fanout/text-mention";
import * as watch from "@/lib/notifications/fanout/watch";
import { takeDailyDigests } from "@/lib/notifications/digest";
import { sweepNotices } from "@/lib/notifications/inbox";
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
      // digest's way: a failure here is logged, and the digest still goes.
      try {
        await queueWaitingSummaries(db);
      } catch (err) {
        console.error("[notices] the summary of what waits failed; the digests still run", err);
      }
      await takeDailyDigests(db);
    },
  },
  { name: "notice-sweep", everyMs: 3_600_000, run: async (db) => void (await sweepNotices(db)) },
];
