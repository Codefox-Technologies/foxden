import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import type { Via } from "./hold";

/**
 * What goes out of the company and cannot be called back, by kind: each has one source (`./sources/<kind>.ts`) that
 * answers what of it waits for a person and what is dated. Some asks send nothing and are held as the rest are: a
 * change that loosens a switch, and a person's erase.
 */
export type OutwardKind =
  | "campaign"
  | "journey"
  | "page"
  | "short_link"
  | "post"
  | "form"
  | "blog_post"
  | "guide"
  | "site"
  | "reply"
  | "ad_audience"
  | "ad_conversion"
  | "site_tracking"
  | "archive_entry"
  | "results_share"
  | "results_report"
  | "score_rules"
  | "sequence"
  | "outreach_reply"
  | "person_erase";

export interface WaitingItem {
  kind: OutwardKind;
  id: string;
  title: string;
  /** A second line under the title (a campaign's subject), or null. */
  detail: string | null;
  href: string;
  asks: string;
  askedBy: { id: string; name: string; agent: boolean } | null;
  /** Nobody asked: a rule holds it, since `askedAt`, and `askedBy` is null. */
  heldBy?: string;
  /** A post's line due to be posted by hand: nothing is released, and `askedAt` is when it came due. */
  byHand?: true;
  /** Decided on its own page, not in the review drawer. */
  onPage?: true;
  askedAt: Date;
  askedFor: Date | null;
  note: string | null;
  /** Read now. */
  where: string;
  /** On its page. */
  decide: boolean;
  /** Journeys: how many would enter now. */
  count?: number;
}

/** A task has a date, but never goes through the release queue. */
export type CalendarKind = OutwardKind;

export interface CalendarItem {
  kind: CalendarKind;
  id: string;
  title: string;
  at: Date;
  state: string;
  words: string;
  tone: "success" | "warning" | "danger" | "info" | null;
  href: string;
  where: string;
  networks?: string[];
  movable: boolean;
  fingerprint?: string;
}

export interface CalendarMove {
  at: Date;
  zone?: string;
  fingerprint?: string;
}

export interface WaitingCount {
  waiting: number;
  decide: number;
}

export interface OutwardSource {
  kind: OutwardKind;
  waiting(dbx: DbOrTx, viewer: User): Promise<WaitingItem[]>;
  /** Where building them costs (an audience read per campaign, a cohort per journey). */
  counts?(dbx: DbOrTx, viewer: User): Promise<WaitingCount>;
  between?(dbx: DbOrTx, from: Date, to: Date, viewer: User): Promise<CalendarItem[]>;
  /** The item as it now stands and, when the time had to change (a clock change), why. */
  move?(db: Db, by: User, id: string, to: CalendarMove, via: Via): Promise<Refused | { item: CalendarItem; said: string | null }>;
}
