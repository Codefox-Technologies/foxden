import { and, eq, gt, sql } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { DbOrTx } from "@/db/client";
import { accessEvents } from "@/db/schema";
import type { AppMirror } from "@/modules/mirror/service";

/**
 * Whether a product has read the latest changes to who may use it: the one answer, for every page that says it
 * (Products and Access changes). They used to subtract the product's position from the newest position of its own
 * changes, each in its own copy, and that number is not a count of anything: positions come from one sequence shared
 * by every product, so a product with two changes read as "7 behind" because five other products' changes sat
 * between them. What a person can act on is how many of this product's changes it has not read, so that is counted.
 *
 * A product reads the feed when it next decides about somebody (`createAccessRuntime` in the shared feed runtime:
 * a poll before a decision, at most once a minute) and keeps its position in memory. So a product that has just
 * restarted, or that nobody has used since a change, reports an earlier position until its next request. Nothing is
 * lost in between: it reads before it decides. The words say that, where they used to say "behind".
 */
export interface AccessHeard {
  /**
   * `current`: nothing left to read. `waiting`: changes it has not read yet. `off`: the product does not follow the
   * feed at all. `unknown`: it did not answer, or did not say how far it has read.
   */
  state: "current" | "waiting" | "off" | "unknown";
  /** How many of this product's own changes it has not read; null while that is not known. */
  waiting: number | null;
  /** A few words for a chip or a table cell. */
  label: string;
  /** The same as a sentence, for a tooltip and a screen reader. */
  detail: string;
  /** The console's tone words (`Badge` in `components/ui`): good, a warning below ten waiting, bad from ten. */
  tone: "neutral" | "good" | "warn" | "bad";
}

/** From this many unread changes the cell turns from a warning to a problem. */
export const MANY_WAITING = 10;

/** The position a product reports, when it is one: digits, as the feed serves them. */
function reportedCursor(mirror: AppMirror | null | undefined): string | null {
  const cursor = mirror?.status === "ok" ? mirror.feedCursor : null;
  return cursor && /^\d{1,20}$/.test(cursor) ? cursor : null;
}

/**
 * The answer for one product, from its mirror and the count of its own changes after the position it reports
 * (`unreadChanges`). Pure, so every state is a test without a database or a product.
 */
export function accessHeard(mirror: AppMirror | null | undefined, unread: number | null): AccessHeard {
  if (!mirror || mirror.status !== "ok") {
    const label = mirror?.status === "unreachable" ? "Not answering" : "Not connected";
    return { state: "unknown", waiting: null, label, detail: "It did not answer, so how far it has read is not known.", tone: "neutral" };
  }
  if (mirror.enforcement === "off") {
    return { state: "off", waiting: null, label: "Not following changes", detail: "It is set not to follow access changes from Admin.", tone: "neutral" };
  }
  if (reportedCursor(mirror) === null || unread === null) {
    return { state: "unknown", waiting: null, label: "Has not reported yet", detail: "It has not reported how far it has read yet.", tone: "neutral" };
  }
  if (unread === 0) {
    return { state: "current", waiting: 0, label: "Up to date", detail: "It has read every change.", tone: "good" };
  }
  const changes = `${unread} change${unread === 1 ? "" : "s"}`;
  return {
    state: "waiting",
    waiting: unread,
    label: `${changes} to read`,
    detail: `It has ${changes} to read, and reads ${unread === 1 ? "it" : "them"} the next time someone uses it.`,
    tone: unread < MANY_WAITING ? "warn" : "bad",
  };
}

/** How many of `app`'s own access changes come after `cursor`: what a product at that position has not read. */
export async function unreadChanges(db: DbOrTx, app: AppId, cursor: string): Promise<number> {
  const [row] = await db
    .select({ unread: sql<number>`count(*)::int` })
    .from(accessEvents)
    // The parameter is cast, not the column, so `access_events_app_cursor_idx` serves it (as `readFeed` does).
    .where(and(eq(accessEvents.app, app), gt(accessEvents.cursor, sql`cast(${cursor} as bigint)`)));
  return row?.unread ?? 0;
}

/**
 * Every given product's answer, keyed by app. The one call both pages make: pass the mirrors the page already
 * read. A product that reported no position costs no query.
 */
export async function accessHeardByApp(db: DbOrTx, mirrors: readonly AppMirror[]): Promise<Map<AppId, AccessHeard>> {
  const rows = await Promise.all(
    mirrors.map(async (mirror) => {
      const cursor = mirror.enforcement === "off" ? null : reportedCursor(mirror);
      return [mirror.app, accessHeard(mirror, cursor === null ? null : await unreadChanges(db, mirror.app, cursor))] as const;
    }),
  );
  return new Map(rows);
}
