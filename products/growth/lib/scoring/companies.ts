import { type GrowthCompany } from "@codefox/shared/contracts/growth-fennec.ts";
import { eq, sql, type SQL } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { fennecCompanies, fennecLink } from "@/lib/db/schema";
import { askFennec, type FennecTrouble } from "@/lib/fennec/client";
import { companiesChanged } from "@codefox/shared/suite/fennec-growth-messages.ts";
import { fennecPeer } from "@/lib/config/env";

/**
 * Fennec's companies, read only. One Fennec no longer has is marked gone and removed 30 days later. A test company is
 * left out of every company figure and field. A Fennec that predates the door answers 404: nothing is read, and
 * nothing is said.
 */

const PAGE = 500;
const DAY = 86_400_000;

/** A full read marks gone every company it did not see since it began, however many runs it took. */
export async function readCompanies(db: Db, now: () => Date = () => new Date(), maxPages = 20): Promise<{ read: number; gone: number } | { trouble: FennecTrouble }> {
  const [link] = await db
    .select({ cursor: fennecLink.companiesCursor, readAt: fennecLink.companiesReadAt, fullCursor: fennecLink.companiesFullCursor, fullStartedAt: fennecLink.companiesFullStartedAt })
    .from(fennecLink)
    .where(eq(fennecLink.id, 1));
  if (!link) return { read: 0, gone: 0 };
  const full = link.fullStartedAt !== null || !link.readAt || now().getTime() - link.readAt.getTime() >= DAY;
  const startedAt = link.fullStartedAt ?? now();
  let cursor = full ? (link.fullStartedAt ? link.fullCursor : null) : link.cursor;
  let read = 0;
  for (let page = 0; page < maxPages; page++) {
    const asked = await askFennec(companiesChanged, { cursor, limit: PAGE });
    if (!asked.ok) return asked.why === "refused" && asked.status === 404 ? { read, gone: 0 } : { trouble: asked.why };
    await applyCompanies(db, asked.data.companies, now());
    read += asked.data.companies.length;
    cursor = asked.data.next;
    if (!asked.data.more) {
      let gone = 0;
      await db.transaction(async (tx) => {
        if (full) {
          const marked = await tx.execute<{ id: string }>(sql`UPDATE fennec_companies SET gone_at = ${startedAt.toISOString()}::timestamptz WHERE seen_at < ${startedAt.toISOString()}::timestamptz AND gone_at IS NULL RETURNING id`);
          gone = [...marked].length;
        }
        await tx
          .update(fennecLink)
          .set({ companiesCursor: cursor, ...(full ? { companiesReadAt: startedAt, companiesFullCursor: null, companiesFullStartedAt: null } : {}) })
          .where(eq(fennecLink.id, 1));
      });
      return { read, gone };
    }
  }
  await db
    .update(fennecLink)
    .set(full ? { companiesFullCursor: cursor, companiesFullStartedAt: startedAt } : { companiesCursor: cursor })
    .where(eq(fennecLink.id, 1));
  return { read, gone: 0 };
}

/** Fennec's own link when it is on Fennec's origin, else built there. */
function linkOf(c: GrowthCompany, origin: string | null): string {
  const own = origin ? `${origin}/companies/${encodeURIComponent(c.id)}` : null;
  try {
    if (!origin || new URL(c.url).origin === new URL(origin).origin) return c.url;
  } catch {
  }
  return own!;
}

export async function applyCompanies(dbx: DbOrTx, list: readonly GrowthCompany[], now: Date): Promise<void> {
  if (!list.length) return;
  const origin = fennecPeer()?.origin ?? null;
  // The last copy of an id winning: one statement cannot upsert a row twice.
  const rows = [...new Map(list.map((c) => [c.id, c])).values()].map((c) => ({
    id: c.id,
    name: c.name,
    websiteHost: c.websiteHost,
    vertical: c.vertical,
    companySize: c.companySize,
    location: c.location,
    isTest: c.isTest,
    url: linkOf(c, origin),
    fennecUpdatedAt: new Date(c.updatedAt),
    seenAt: now,
    goneAt: null,
  }));
  await dbx
    .insert(fennecCompanies)
    .values(rows)
    .onConflictDoUpdate({
      target: fennecCompanies.id,
      set: {
        name: sql`excluded.name`,
        websiteHost: sql`excluded.website_host`,
        vertical: sql`excluded.vertical`,
        companySize: sql`excluded.company_size`,
        location: sql`excluded.location`,
        isTest: sql`excluded.is_test`,
        url: sql`excluded.url`,
        fennecUpdatedAt: sql`excluded.fennec_updated_at`,
        seenAt: sql`excluded.seen_at`,
        goneAt: null,
      },
    });
}

export const liveCompany = (alias: SQL = sql`c.fennec_company_id`, cond: SQL = sql`TRUE`): SQL =>
  sql`EXISTS (SELECT 1 FROM fennec_companies fc WHERE fc.id = ${alias} AND NOT fc.is_test AND fc.gone_at IS NULL AND ${cond})`;

export const companyScoreSql = (companyId: SQL): SQL =>
  sql`(SELECT coalesce(round(sum(s.value)), 0) FROM contacts p JOIN contact_scores s ON s.contact_id = p.id AND s.score_key = 'main' WHERE p.fennec_company_id = ${companyId} AND p.archived_at IS NULL)`;
