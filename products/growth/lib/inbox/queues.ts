import type { ReactNode } from "react";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { openForViewer } from "@/lib/listening/inbox";
import { outboundInboxQueue } from "@/lib/outbound/inbox-queue";
import type { ReviewQueueItem } from "@/packages/brand/react/ReviewQueue";

/**
 * The one Inbox's queues beside listening's own: an area whose work waits for a person draws its queue here
 * instead of keeping a second list.
 */
export interface InboxQueue {
  key: string;
  label: string;
  aside?: string;
  count(dbx: DbOrTx, viewer: User): Promise<number>;
  rows(db: Db, viewer: User, opts: { href: (id: string) => string; now: Date }): Promise<ReviewQueueItem[]>;
  /** One item's drawer over the Inbox, or null when it is not there for this person. */
  drawer(db: Db, viewer: User, id: string, opts: { base: string; queue: readonly string[] }): Promise<ReactNode | null>;
}

/** Each area's queue, once (null until the area has one). */
export const INBOX_QUEUES: Readonly<Record<"outbound", InboxQueue | null>> = {
  outbound: outboundInboxQueue,
};

export function inboxQueues(): InboxQueue[] {
  return Object.values(INBOX_QUEUES).filter((q): q is InboxQueue => q !== null);
}

export async function inboxOpenForViewer(dbx: DbOrTx, viewer: User): Promise<number> {
  const counts = await Promise.all([openForViewer(dbx, viewer), ...inboxQueues().map((q) => q.count(dbx, viewer))]);
  return counts.reduce((a, b) => a + b, 0);
}
