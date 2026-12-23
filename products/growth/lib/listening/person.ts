import { sql, type SQL } from "drizzle-orm";
import { personOf } from "@/lib/compliance/people/kit";
import { postedTo } from "@/lib/compliance/people/outside";
import { handleOf, HANDLE_NETWORKS } from "@/lib/compliance/people/subject";
import type { PersonSubject } from "@/lib/compliance/types";
import type { DbOrTx } from "@/lib/db/client";
import { forgetAuthor, forgetAuthorIn } from "./forget";

export function byHandles(s: PersonSubject): SQL {
  const read = s.handles.map(handleOf).filter((h) => h !== null);
  if (!read.length) return sql`false`;
  return sql`(${sql.join(
    read.map((h) => sql`(coalesce(m.network, m.source) = ${h.network} AND lower(ltrim(m.author_handle, '@')) = ${h.handle})`),
    sql` OR `,
  )})`;
}

async function authorsOf(dbx: DbOrTx, s: PersonSubject): Promise<string[]> {
  const rows = (await dbx.execute(sql`SELECT DISTINCT ON (m.author_key) m.id FROM mentions m WHERE ${byHandles(s)} AND m.author_key IS NOT NULL ORDER BY m.author_key, m.id`)) as unknown as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

function forgottenAs(s: PersonSubject): SQL {
  const shown = s.handles
    .map(handleOf)
    .filter((h) => h !== null)
    .map((h) => `@${h.handle} on ${HANDLE_NETWORKS[h.network]}`.toLowerCase());
  return shown.length
    ? sql`lower(f.shown_as) IN (${sql.join(
        shown.map((x) => sql`${x}`),
        sql`, `,
      )})`
    : sql`false`;
}

/** Listening keeps no address, so only handles find anything here. */
export const listeningPerson = personOf(
  "Mentions they wrote, and whether they were forgotten",
  [
    {
      kind: "mention",
      from: (s) => sql`FROM mentions m WHERE ${byHandles(s)}`,
      at: sql`coalesce(m.published_at, m.heard_at)`,
      select: sql`m.source, m.network, m.author_name, m.author_handle, m.title, m.words, m.url`,
      order: sql`m.id`,
    },
    {
      kind: "forgotten",
      stays: true,
      from: (s) => sql`FROM listening_forgotten f WHERE ${forgottenAs(s)}`,
      at: sql`f.forgotten_at`,
      select: sql`f.shown_as`,
      order: sql`f.author_key`,
    },
  ],
  {
    // An alert names a mention's words and author unless its rule leaves them out, and Forget never reaches a copy
    // already posted.
    outside: (dbx, s) =>
      postedTo(
        dbx,
        sql`p.source = 'alert' AND p.alert_ids && ARRAY(SELECT f.id FROM alert_firings f JOIN alert_rules r ON r.id = f.rule_id WHERE NOT r.leave_out_who AND f.mention_ids && ARRAY(SELECT m.id FROM mentions m WHERE ${byHandles(s)}))::text[]`,
        (n) => `${n === 1 ? "1 alert" : `${n} alerts`} about what they wrote, with their words and name, went to`,
      ),
    stops: [
      {
        key: "listening",
        label: "Forget them in listening",
        done: "listening forgot them",
        applies: async (dbx, s) => (await authorsOf(dbx, s)).length > 0,
        // Open to anyone, never held.
        async run(db, by, s) {
          for (const mentionId of await authorsOf(db, s)) {
            const r = await forgetAuthor(db, by, mentionId);
            if ("error" in r) return r;
          }
        },
      },
    ],
    // Listed, so nothing of theirs is kept again.
    async erase(tx, s) {
      let deleted = 0;
      for (const id of await authorsOf(tx, s)) {
        const r = await forgetAuthorIn(tx, { type: "system" }, id);
        if (!("error" in r)) deleted += r.deleted;
      }
      return deleted;
    },
  },
);
