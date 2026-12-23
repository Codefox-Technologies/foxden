/**
 * Whoever owns a client in Fennec, or a deal with it that is not lost, works in its space here.
 * - It raises, it never opens: only a space everyone in the organisation already reads gets such a row.
 * Anyone may take a company on in Fennec, so a space kept to named people is never opened by it.
 * - Somebody given a right by hand keeps exactly that.
 * - The row goes in the same transaction when Fennec no longer names the person, they are switched off, or
 * the space is unlinked or narrowed.
 * The rows are `space_members` rows (`via`), so every check that asks what somebody may do in a space asks
 * nothing new.
 */
import { sql } from "drizzle-orm";
import type { FennecAccountPeople, LibraryAccountPeopleAnswer } from "@codefox/shared/contracts/library-fennec.ts";
import { fennecPeer } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { audit } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

/** Said to a manager who would lower or take such a right: it follows Fennec, so it is changed there. */
export const FOLLOWS_FENNEC = "They own this client, or a deal with it, in Customers, so they can edit its space. To end that, change the owner there.";

/** Said after removing somebody whose own right goes and Fennec's takes its place. */
export const STILL_EDITS = "What was given here is gone. They still edit the space, as they own this client, or a deal with it, in Customers.";

/**
 * One settle at a time. A change that locks a space's row and then settles takes this first, since a
 * settle takes the spaces' rows after it.
 */
export const lockAccounts = (tx: DbOrTx, organisationId: string) => tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`fennec:accounts:${organisationId}`}))`);

/**
 * Disconnected, what Fennec last said gives nobody anything: a manager can take away the rights it gave,
 * and they do not come back.
 */
export const fennecDecides = () => fennecPeer() !== null;

/** What a settle looks at: the spaces a change was about, or the one person it was. */
type Settle = { spaceIds: string[] } | { userId: string };

/**
 * Only the `via = 'fennec'` rows of these spaces, or of this person, with the caller's change. A deleted
 * space keeps its rows: nobody reads it, and a restore finds them right.
 */
export async function settleAccounts(db: DbOrTx, organisationId: string, of: Settle): Promise<void> {
  const [ours, theirs] = "userId" in of ? [sql`u.id = ${of.userId}`, sql`m.user_id = ${of.userId}`] : [sql`s.id = ANY(${sql.param(of.spaceIds)}::text[])`, sql`m.space_id = ANY(${sql.param(of.spaceIds)}::text[])`];
  await db.transaction(async (tx) => {
    await lockAccounts(tx, organisationId);
    const changes = (await tx.execute(sql`
      WITH due AS (
        SELECT DISTINCT s.id AS space_id, u.id AS user_id
          FROM fennec_accounts a
          CROSS JOIN LATERAL unnest(a.people) AS named(email)
          JOIN users u ON u.email = named.email AND u.organisation_id = a.organisation_id AND u.kind = 'person' AND u.deactivated_at IS NULL
          JOIN space_types t ON t.organisation_id = a.organisation_id AND t.link_app = 'fennec' AND t.link_record_type = 'company'
          JOIN spaces s ON s.organisation_id = a.organisation_id AND s.type_id = t.id AND s.linked_record_id = a.company_id
         WHERE a.organisation_id = ${organisationId} AND s.kind = 'shared' AND s.visibility = 'org' AND ${fennecDecides()} AND ${ours}
      ), had AS (
        SELECT m.space_id, m.user_id, m.via FROM space_members m WHERE m.organisation_id = ${organisationId} AND ${theirs}
      )
      SELECT coalesce(d.space_id, h.space_id) AS space_id, coalesce(d.user_id, h.user_id) AS user_id, d.user_id IS NOT NULL AS gains
        FROM due d FULL JOIN had h ON h.space_id = d.space_id AND h.user_id = d.user_id
       WHERE h.user_id IS NULL OR (h.via = 'fennec' AND d.user_id IS NULL)
       ORDER BY 1, 2`)) as unknown as Array<{ space_id: string; user_id: string; gains: boolean }>;
    if (!changes.length) return;
    // The spaces' rows first, as a manager's change of a right takes them (lib/spaces/write.ts): no write in flight straddles it.
    const ids = [...new Set(changes.map((c) => c.space_id))];
    await tx.execute(sql`SELECT id FROM spaces WHERE id = ANY(${sql.param(ids)}::text[]) ORDER BY id FOR UPDATE`);
    for (const c of changes) {
      if (c.gains) await tx.execute(sql`INSERT INTO space_members (organisation_id, space_id, user_id, space_right, via) VALUES (${organisationId}, ${c.space_id}, ${c.user_id}, 'edit', 'fennec') ON CONFLICT (space_id, user_id) DO NOTHING`);
      else await tx.execute(sql`DELETE FROM space_members WHERE space_id = ${c.space_id} AND user_id = ${c.user_id} AND via = 'fennec'`);
    }
    // In slices, since one message may change thousands.
    for (let i = 0; i < changes.length; i += 1000) {
      await tx.insert(audit).values(
        changes.slice(i, i + 1000).map((c) => ({ id: newId("aud"), organisationId, actorId: null, action: "space.member_right", subjectKind: "space", subjectId: c.space_id, detail: { userId: c.user_id, from: c.gains ? null : "edit", to: c.gains ? "edit" : null, via: "fennec" } })),
      );
    }
  });
}

/** What Fennec says of who works on each account, kept when it is newer than what is here, and the spaces brought in line. */
export async function receiveAccountPeople(db: Db, message: FennecAccountPeople): Promise<LibraryAccountPeopleAnswer> {
  const at = new Date(message.emittedAt).toISOString();
  await db.transaction(async (tx) => {
    // Before the rows, so two messages naming the same companies in another order wait for each other here.
    await lockAccounts(tx, message.orgId);
    for (const a of message.accounts) {
      await tx.execute(sql`
        INSERT INTO fennec_accounts (organisation_id, company_id, people, said_at) VALUES (${message.orgId}, ${a.companyId}, ${sql.param([...new Set(a.people)])}::text[], ${at}::timestamptz)
        ON CONFLICT (organisation_id, company_id) DO UPDATE SET people = EXCLUDED.people, said_at = EXCLUDED.said_at WHERE fennec_accounts.said_at < EXCLUDED.said_at`);
    }
    const linked = (await tx.execute(sql`
      SELECT s.id FROM spaces s JOIN space_types t ON t.id = s.type_id AND t.link_app = 'fennec' AND t.link_record_type = 'company'
       WHERE s.organisation_id = ${message.orgId} AND s.linked_record_id = ANY(${sql.param(message.accounts.map((a) => a.companyId))}::text[])`)) as unknown as Array<{ id: string }>;
    if (linked.length) await settleAccounts(tx, message.orgId, { spaceIds: linked.map((s) => s.id) });
  });
  return { outcome: "taken" };
}
