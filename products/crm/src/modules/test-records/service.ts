import { eq, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { companies, deals, leads, partnerLeads } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";

/**
 * These are the only definitions of a test record: every report asks them, and every number leaves a test
 * record out. A flagged company makes its leads, opportunities and people test, decided at read time and
 * never copied down, so unflagging restores them. Pass the row's id qualified with its table or alias
 * (`d.id`, `analytics_events.contact_id`): a bare `contact_id`, or an outer alias spelt like a `test_*`
 * one below, would bind inside the subquery. A null id is never a test, so an event whose deal was deleted
 * still counts.
 */

export function isTestCompany(companyId: SQLWrapper): SQL {
  return sql`EXISTS (SELECT 1 FROM companies test_co WHERE test_co.id = ${companyId} AND test_co.is_test)`;
}

/** The lead's company is its own, else its person's. */
export function isTestLead(leadId: SQLWrapper): SQL {
  return sql`EXISTS (
    SELECT 1 FROM leads test_l
    JOIN contacts test_ct ON test_ct.id = test_l.contact_id
    LEFT JOIN companies test_co ON test_co.id = COALESCE(test_l.company_id, test_ct.company_id)
    WHERE test_l.id = ${leadId} AND (test_l.is_test OR test_co.is_test)
  )`;
}

/** The opportunity is flagged, or its company is. */
export function isTestDeal(dealId: SQLWrapper): SQL {
  return sql`EXISTS (
    SELECT 1 FROM deals test_d
    LEFT JOIN companies test_co ON test_co.id = test_d.company_id
    WHERE test_d.id = ${dealId} AND (test_d.is_test OR test_co.is_test)
  )`;
}

/**
 * Their company is flagged, or they have leads and every one is a test. Every lead, not any: a real person
 * with two leads, one of them flagged, still counts.
 */
export function isTestContact(contactId: SQLWrapper): SQL {
  return sql`EXISTS (
    SELECT 1 FROM contacts test_ct
    LEFT JOIN companies test_co ON test_co.id = test_ct.company_id
    WHERE test_ct.id = ${contactId}
      AND (test_co.is_test OR (
        EXISTS (SELECT 1 FROM leads test_l WHERE test_l.contact_id = test_ct.id)
        AND NOT EXISTS (
          SELECT 1 FROM leads test_l
          LEFT JOIN companies test_lco ON test_lco.id = test_l.company_id
          WHERE test_l.contact_id = test_ct.id AND NOT test_l.is_test AND test_lco.is_test IS NOT TRUE
        )
      ))
  )`;
}

/** The partnership lead's company is its own, else its person's. */
export function isTestPartnerLead(partnerLeadId: SQLWrapper): SQL {
  return sql`EXISTS (
    SELECT 1 FROM partner_leads test_pl
    JOIN contacts test_ct ON test_ct.id = test_pl.contact_id
    LEFT JOIN companies test_co ON test_co.id = COALESCE(test_pl.company_id, test_ct.company_id)
    WHERE test_pl.id = ${partnerLeadId} AND (test_pl.is_test OR test_co.is_test)
  )`;
}

/**
 * The partnership lead it was converted from is a test, or its own company is flagged. Left out of the
 * partner figures; its portal still works.
 */
export function isTestPartner(partnerId: SQLWrapper): SQL {
  return sql`EXISTS (
    SELECT 1 FROM partners test_p
    LEFT JOIN companies test_pco ON test_pco.id = test_p.company_id
    WHERE test_p.id = ${partnerId} AND (test_pco.is_test OR ${isTestPartnerLead(sql`test_p.partner_lead_id`)})
  )`;
}

/** A call or an event is a test's when the person or the opportunity it is about is one. */
export function touchesTestRecord(contactId: SQLWrapper, dealId: SQLWrapper): SQL {
  return sql`(${isTestContact(contactId)} OR ${isTestDeal(dealId)})`;
}

export const TEST_RECORD_KINDS = ["company", "lead", "deal", "partner_lead"] as const;
export type TestRecordKind = (typeof TEST_RECORD_KINDS)[number];

export class TestRecordError extends Error {}

const TABLES = { company: companies, lead: leads, deal: deals, partner_lead: partnerLeads } as const;
const NOUNS: Record<TestRecordKind, string> = { company: "company", lead: "lead", deal: "opportunity", partner_lead: "partnership lead" };

/**
 * Admins only: the screen action and the MCP tool both check. `updated_at` is left alone on purpose: the
 * board keeps a closed deal for 30 days after it, so flagging an old lost test deal would bring it back.
 * No actor is the milestone log's build applying a flag a person approved.
 */
export async function setTestRecord(
  tx: DbOrTx,
  input: { kind: TestRecordKind; id: string; isTest: boolean },
  actorUserId: string | null,
): Promise<{ ok: true; changed: boolean }> {
  const table = TABLES[input.kind];
  const [row] = await tx.select({ isTest: table.isTest }).from(table).where(eq(table.id, input.id)).limit(1);
  if (!row) throw new TestRecordError(`No ${NOUNS[input.kind]} has the id ${input.id}.`);
  if (row.isTest === input.isTest) return { ok: true, changed: false };
  await tx.update(table).set({ isTest: input.isTest }).where(eq(table.id, input.id));
  await writeAudit(tx, {
    actorUserId,
    action: `${input.kind}.test_record_set`,
    entityType: input.kind,
    entityId: input.id,
    before: { isTest: row.isTest },
    after: { isTest: input.isTest },
  });
  return { ok: true, changed: true };
}
