import { BOUNDED_SOURCES } from "./source-policy";
import { headlineStaysSql } from "./keeping";
import { mentions } from "@/lib/db/schema";
import { sql, inArray, type SQL } from "drizzle-orm";
import { stripCopies } from "./copies";
import type { Db } from "@/lib/db/client";
import { getListeningSettings } from "./settings";
import { UNTIL_DELETED } from "./words";
import { retryOnDeadlock } from "@/lib/db/deadlock";

/**
 * 5,000 rows a batch until done.
 * - Words, names, handles, a person's title and a comment's parent words go once `words_until` passes. An inbox item
 * still open, or done less than 7 days ago, keeps them; a source's own shorter rule always wins.
 * - An author's name, handle and profile address go once `name_until` passes.
 * - A row goes `keep_days` plus 30 days after it was heard, unless it is open in the inbox; its counts live on in
 * `mention_days`.
 */
const BATCH = 5_000;

async function inBatches(run: () => Promise<number>): Promise<number> {
  let total = 0;
  for (;;) {
    const n = await run();
    total += n;
    if (n < BATCH) return total;
  }
}

/**
 * Decided by the row's source, never by today's setting. Anything that reads words before the sweep runs treats them
 * as gone already.
 */
export function wordsGone(now: Date): SQL {
  const at = now.toISOString();
  return sql`(mentions.words_until <= ${at}::timestamptz AND (
    ${inArray(mentions.source, BOUNDED_SOURCES)} OR EXISTS (SELECT 1 FROM listening_sources s WHERE s.id = mentions.source AND s.keep_hours IS NOT NULL)
    OR (mentions.source = 'own' AND mentions.network = 'linkedin')
    OR NOT (mentions.in_inbox AND (mentions.status = 'open' OR coalesce(mentions.done_at, '-infinity'::timestamptz) > ${at}::timestamptz - interval '7 days'))
  ))`;
}

const asSaid = (r: unknown) => {
  const x = r as { id: string; title: string | null; words: string | null; author_name: string | null; author_handle: string | null };
  return { id: x.id, title: x.title, words: x.words, authorName: x.author_name, authorHandle: x.author_handle };
};

export async function sweepWords(db: Db, now: Date): Promise<number> {
  return inBatches(async () =>
    // A batch a deadlock aborted is tried once more.
    retryOnDeadlock(() => db.transaction(async (tx) => {
      // One batch, chosen once: its copies go, then its words.
      const due = await tx.execute(sql`
        SELECT id, title, words, author_name, author_handle FROM mentions
         WHERE (words IS NOT NULL OR author_name IS NOT NULL OR author_handle IS NOT NULL OR author_url IS NOT NULL OR (NOT (${headlineStaysSql()}) AND title IS NOT NULL) OR parent ? 'words' OR reach ? 'followers')
           AND ${wordsGone(now)}
         ORDER BY id
         LIMIT ${BATCH}
         FOR UPDATE SKIP LOCKED`);
      if (!due.length) return 0;
      const rows = due.map(asSaid);
      await stripCopies(tx, rows);
      const ids = rows.map((r) => r.id);
      const done = await tx.execute(sql`
        UPDATE mentions SET words = NULL, author_name = NULL, author_handle = NULL, author_url = NULL,
               title = CASE WHEN ${headlineStaysSql()} THEN title ELSE NULL END,
               parent = CASE WHEN parent IS NULL THEN NULL ELSE parent - 'words' - 'author_name' END,
               reach = CASE WHEN reach ? 'followers' THEN reach - 'followers' ELSE reach END
         WHERE id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})
        RETURNING id`);
      return done.length;
    })),
  );
}

export async function sweepNames(db: Db, now: Date): Promise<number> {
  const at = now.toISOString();
  return inBatches(async () => {
    const rows = await db.execute(sql`
      UPDATE mentions SET author_name = NULL, author_handle = NULL, author_url = NULL, parent = CASE WHEN parent IS NULL THEN NULL ELSE parent - 'author_name' END,
             reach = CASE WHEN reach ? 'followers' THEN reach - 'followers' ELSE reach END
       WHERE id IN (SELECT id FROM mentions WHERE name_until <= ${at}::timestamptz AND (author_name IS NOT NULL OR author_handle IS NOT NULL OR author_url IS NOT NULL OR parent ? 'author_name' OR reach ? 'followers') LIMIT ${BATCH})
      RETURNING id`);
    return rows.length;
  });
}

export async function sweepRows(db: Db, now: Date): Promise<number> {
  const { keepDays } = await getListeningSettings(db);
  // No row goes for its age; a deletion where it was written, or a forget, still takes it.
  if (keepDays === UNTIL_DELETED) return 0;
  const at = now.toISOString();
  return inBatches(async () =>
    retryOnDeadlock(() => db.transaction(async (tx) => {
      // What the deleted rows held takes their copies with it, in the same transaction.
      const rows = await tx.execute(sql`
        DELETE FROM mentions WHERE id IN (
          SELECT id FROM mentions
           WHERE heard_at < ${at}::timestamptz - make_interval(days => ${keepDays + 30})
             AND NOT (in_inbox AND status = 'open')
           LIMIT ${BATCH})
        RETURNING id, title, words, author_name, author_handle`);
      await stripCopies(tx, rows.map(asSaid));
      return rows.length;
    })),
  );
}
