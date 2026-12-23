import { and, eq, gt, sql } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { DbOrTx } from "@/db/client";
import { accessEvents } from "@/db/schema";
import type { AppMirror } from "@/modules/mirror/service";

/**
 * Counts this product's own unread changes. Never subtract positions: one sequence is shared by every product,
 * so the difference counts other products' changes too.
 * A product keeps its position in memory and reads the feed when it next decides about somebody, so one that
 * has just restarted reports an earlier position. Nothing is lost: it reads before it decides.
 */
interface AccessHeard {
  /**
   * `off`: the product does not follow the feed at all. `unknown`: it did not answer, or did not say how far it
   * has read.
   */
  state: "current" | "waiting" | "off" | "unknown";
  /** Null while that is not known. */
  waiting: number | null;
  label: string;
  detail: string;
  tone: "neutral" | "good" | "warn" | "bad";
}

export const MANY_WAITING = 10;

function reportedCursor(mirror: AppMirror | null | undefined): string | null {
  const cursor = mirror?.status === "ok" ? mirror.feedCursor : null;
  return cursor && /^\d{1,20}$/.test(cursor) ? cursor : null;
}

/** Pure, so every state is a test without a database or a product. */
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

export async function unreadChanges(db: DbOrTx, app: AppId, cursor: string): Promise<number> {
  const [row] = await db
    .select({ unread: sql<number>`count(*)::int` })
    .from(accessEvents)
    // The parameter is cast, not the column, so `access_events_app_cursor_idx` serves it.
    .where(and(eq(accessEvents.app, app), gt(accessEvents.cursor, sql`cast(${cursor} as bigint)`)));
  return row?.unread ?? 0;
}

/** Pass the mirrors the page already read. A product that reported no position costs no query. */
export async function accessHeardByApp(db: DbOrTx, mirrors: readonly AppMirror[]): Promise<Map<AppId, AccessHeard>> {
  const rows = await Promise.all(
    mirrors.map(async (mirror) => {
      const cursor = mirror.enforcement === "off" ? null : reportedCursor(mirror);
      return [mirror.app, accessHeard(mirror, cursor === null ? null : await unreadChanges(db, mirror.app, cursor))] as const;
    }),
  );
  return new Map(rows);
}
