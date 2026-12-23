import type { Db } from "@/lib/db/client";
import type { MentionParent } from "@/lib/db/schema/listening";
import type { AccountRow } from "@/lib/social/accounts";
import type { Found, NetworkId, Outcome } from "@/lib/social/networks/types";
import type { Candidate } from "../sources/types";

/** `Outcome` and `Found` are the social area's, so a reply's exactly-once rules are a post target's. */

export interface Heard extends Candidate {
  kind: "comment" | "addressed" | "review" | "message";
  accountId: string;
  /** Set when Growth made the post. */
  postId?: string | null;
  parent?: MentionParent | null;
  /** What a reply must name as its root (Bluesky) or the post URN (LinkedIn). */
  threadRoot?: string | null;
}

export interface ReplyRendition {
  text: string;
}

export interface ReplyCtx {
  replyId: string;
  /** Minted at release: a Bluesky TID, a Mastodon Idempotency-Key, Zernio's key. */
  key: string;
  /** As they went: a network with no key for an answer (LinkedIn, Meta) finds it by them. */
  text: string;
  mention: {
    kind?: string;
    /** `own` for the company's channels, else the open source. */
    source: string;
    alsoOn?: readonly string[];
    network?: string | null;
    remoteId: string;
    url: string;
    threadRoot: string | null;
    parent: MentionParent | null;
    authorHandle: string | null;
  };
  /** A reader without a key finds its reply among the ones since. */
  firstAttemptAt: Date;
  /** Where a send keeps what it learnt on the way (a resolved status id), so a retry does not ask again. */
  stage: Record<string, unknown>;
  saveStage(stage: Record<string, unknown>): Promise<void>;
}

export type ReadableState = "ok" | { state: "needs_permission" | "cannot_read"; words: string };

export interface OwnReader {
  network: NetworkId;
  readable(account: AccountRow): ReadableState;
  /** Oldest first. */
  read(db: Db, account: AccountRow, cursor: Record<string, unknown>): Promise<{ heard: Heard[]; cursor: Record<string, unknown>; warning?: string; retryAfter?: Date }>;
  /** Null when the network no longer has it. */
  again?(db: Db, account: AccountRow, remoteId: string): Promise<Heard | null>;
  /** The same exactly-once rules as a post's target. */
  reply(db: Db, account: AccountRow, r: ReplyRendition, t: ReplyCtx): Promise<Outcome>;
  find(db: Db, account: AccountRow, t: ReplyCtx): Promise<Found>;
}
