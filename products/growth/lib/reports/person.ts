import { sql, type SQL } from "drizzle-orm";
import { isRefused } from "@/lib/access/manage";
import { personOf } from "@/lib/compliance/people/kit";
import type { PersonSubject } from "@/lib/compliance/types";
import type { DbOrTx } from "@/lib/db/client";
import { revokeShare } from "@/lib/results-share/shares";
import { forgetInReports } from "./erase";

/**
 * What reports can hold of a person: a filter's value or a board's text card that names their address or id as typed.
 * The erase takes them out (`forgetInReports`), here for an address with no contact too; the stop revokes every
 * shared link still showing one, never held.
 */

/** The subject's addresses and contact ids as `ILIKE` patterns, or null when it has none. */
function named(s: PersonSubject): SQL | null {
  const names = [...new Set([...s.mailboxes, ...s.contactIds].map((n) => n.trim().toLowerCase()).filter(Boolean))];
  if (!names.length) return null;
  return sql`ARRAY[${sql.join(
    names.map((n) => sql`${`%${n.replace(/[\\%_]/g, (c) => `\\${c}`)}%`}`),
    sql`, `,
  )}]::text[]`;
}

const reportsNaming = (s: PersonSubject): SQL => {
  const p = named(s);
  return p ? sql`r.filters::text ILIKE ANY (${p})` : sql`false`;
};
const boardsNaming = (s: PersonSubject): SQL => {
  const p = named(s);
  return p ? sql`b.cards::text ILIKE ANY (${p})` : sql`false`;
};

async function linksShowing(dbx: DbOrTx, s: PersonSubject): Promise<string[]> {
  const rows = (await dbx.execute(sql`
    SELECT sh.id FROM results_shares sh WHERE sh.state IN ('waiting', 'live') AND (
      EXISTS (SELECT 1 FROM reports r WHERE r.id = ANY (sh.report_ids) AND ${reportsNaming(s)})
      OR EXISTS (SELECT 1 FROM boards b WHERE b.id = sh.board_id AND ${boardsNaming(s)}))
    ORDER BY sh.id`)) as unknown as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

export const reportsPerson = personOf(
  "Saved reports and boards whose definition names them",
  [
    {
      kind: "saved_report",
      from: (s) => sql`FROM reports r WHERE ${reportsNaming(s)}`,
      at: sql`r.updated_at`,
      select: sql`r.name AS report, (r.archived_at IS NOT NULL) AS archived`,
      order: sql`r.id`,
    },
    {
      kind: "board",
      from: (s) => sql`FROM boards b WHERE ${boardsNaming(s)}`,
      at: sql`b.updated_at`,
      select: sql`b.name AS board, (b.archived_at IS NOT NULL) AS archived`,
      order: sql`b.id`,
    },
  ],
  {
    // An address with no contact behind it is taken out here, unless a contact the erase leaves (Fennec's) has that
    // address.
    async erase(tx, s, left) {
      let changed = 0;
      for (const m of s.mailboxes) if (!left.addresses.includes(m)) changed += await forgetInReports(tx, { id: "", email: m, normalizedEmail: m });
      return changed;
    },
    stops: [
      {
        key: "report_links",
        label: "End shared links that show them",
        done: "no shared link shows a report or board that names them",
        applies: async (dbx, s) => (await linksShowing(dbx, s)).length > 0,
        async run(db, by, s) {
          for (const id of await linksShowing(db, s)) {
            const done = await revokeShare(db, by, id);
            if (isRefused(done)) return done;
          }
        },
      },
    ],
  },
);
