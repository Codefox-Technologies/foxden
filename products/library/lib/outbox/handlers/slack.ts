/** Tried only a few times, since a card is news only while the message is. */
import { blobStore } from "@/lib/files/store";
import { describePage, findPages, readJob, recordUnfurls, sendUnfurls } from "@/lib/integrations/slack/unfurl";
import type { DeliveryHandlers, DeliveryJob } from "../jobs";

const unfurl: DeliveryJob = async (payload, { db }) => {
  const job = readJob(payload);
  if (!job) return;
  await sendUnfurls(job, {
    findPages: (ids) => findPages(db, ids),
    describe: (row) => describePage(row, blobStore),
    record: (rows) => recordUnfurls(db, rows),
  });
};

export const jobs: DeliveryHandlers["jobs"] = { "library.deliver.slack.unfurl": unfurl };
export const periodic: DeliveryHandlers["periodic"] = [];
