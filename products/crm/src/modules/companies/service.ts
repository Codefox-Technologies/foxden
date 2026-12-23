import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { relinkRelations } from "@/modules/custom-fields/service";
import type { DbOrTx } from "@/db/client";
import { newId } from "@/common/ids";
import { normalizeCompanyName } from "@/common/normalize";
import { companies, companyAliases, deals } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { enqueueJob } from "@/modules/jobs/service";
import { announceMerge, announceRename } from "@/modules/library/events";
import { rekeyCompanies } from "@/modules/milestones/service";
import type { CompanyUpdate } from "./validation";
import { settleDecisions } from "@/modules/client-record/decisions";

/**
 * An absent key leaves its field unchanged; "" clears a nullable FK (account owner, primary contact,
 * decision-maker).
 */
export async function updateCompany(
  tx: DbOrTx,
  id: string,
  patch: CompanyUpdate,
  actorUserId: string,
): Promise<void> {
  const before = (await tx.select().from(companies).where(eq(companies.id, id)).limit(1))[0];
  if (!before) throw new Error("Company not found");

  await tx
    .update(companies)
    .set({
      // `normalized_name` must move with the name: every dedup path reads it, so a stale one makes the next
      // import of the new name mint a second company.
      ...(patch.name !== undefined
        ? { name: patch.name.trim(), normalizedName: normalizeCompanyName(patch.name) }
        : {}),
      // A person's website replaces one filled in from email addresses.
      ...(patch.website !== undefined ? { website: patch.website || null, websiteSource: null } : {}),
      ...(patch.phone !== undefined ? { phone: patch.phone || null } : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes || null } : {}),
      ...(patch.linkedinUrl !== undefined ? { linkedinUrl: patch.linkedinUrl || null } : {}),
      ...(patch.vertical !== undefined ? { vertical: patch.vertical || null } : {}),
      ...(patch.companySize !== undefined ? { companySize: patch.companySize } : {}),
      ...(patch.location !== undefined ? { location: patch.location || null } : {}),
      ...(patch.accountOwnerId !== undefined ? { accountOwnerId: patch.accountOwnerId || null } : {}),
      ...(patch.primaryContactId !== undefined
        ? { primaryContactId: patch.primaryContactId || null }
        : {}),
      ...(patch.decisionMakerId !== undefined
        ? { decisionMakerId: patch.decisionMakerId || null }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(companies.id, id));

  await writeAudit(tx, {
    actorUserId,
    action: "company.updated",
    entityType: "company",
    entityId: id,
    before: { name: before.name, website: before.website },
    after: { ...patch },
  });

  // A new website makes the brand kit stale. Enqueued in the same transaction.
  if (patch.website !== undefined && patch.website && patch.website !== before.website) {
    await enqueueJob(tx, "company.brand_kit", { companyId: id, actorUserId });
  }
  // A client space in Library follows the name (modules/library/events.ts).
  if (patch.name !== undefined && patch.name.trim() !== before.name) await announceRename(tx, id);
}

/**
 * Companies that share a normalized name, with counts so whoever merges can see which row the work hangs
 * off.
 */
interface DuplicateCompanyGroup {
  normalizedName: string;
  members: Array<{
    id: string;
    name: string;
    createdAt: Date;
    contacts: number;
    leads: number;
    deals: number;
    partners: number;
    partnerLeads: number;
    sites: number;
  }>;
}

/**
 * For a create that may have found an existing company by name: only blanks are filled, so nothing a
 * teammate typed is overwritten.
 */
export async function fillCompanyBlanks(tx: DbOrTx, id: string, patch: CompanyUpdate, actorUserId: string): Promise<void> {
  const [before] = await tx.select().from(companies).where(eq(companies.id, id)).limit(1);
  if (!before) return;
  const held = before as Record<string, unknown>;
  const blanks = Object.fromEntries(Object.entries(patch).filter(([key, value]) => value !== undefined && value !== "" && held[key] == null));
  if (Object.keys(blanks).length > 0) await updateCompany(tx, id, blanks as CompanyUpdate, actorUserId);
}

export async function listDuplicateCompanies(tx: DbOrTx): Promise<DuplicateCompanyGroup[]> {
  const rows = await tx.execute(sql`
    SELECT c.normalized_name,
           c.id,
           c.name,
           c.created_at,
           (SELECT count(*) FROM contacts      x WHERE x.company_id = c.id)::int AS contacts,
           (SELECT count(*) FROM leads         x WHERE x.company_id = c.id)::int AS leads,
           (SELECT count(*) FROM deals         x WHERE x.company_id = c.id)::int AS deals,
           (SELECT count(*) FROM partners      x WHERE x.company_id = c.id)::int AS partners,
           (SELECT count(*) FROM partner_leads x WHERE x.company_id = c.id)::int AS partner_leads,
           (SELECT count(*) FROM sites         x WHERE x.company_id = c.id)::int AS sites
    FROM companies c
    WHERE c.normalized_name IS NOT NULL
      AND c.normalized_name IN (
        SELECT normalized_name FROM companies
        WHERE normalized_name IS NOT NULL
        GROUP BY normalized_name HAVING count(*) > 1
      )
    ORDER BY c.normalized_name, c.created_at
  `);
  const groups = new Map<string, DuplicateCompanyGroup>();
  for (const r of rows as unknown as Array<Record<string, unknown>>) {
    const key = r.normalized_name as string;
    let group = groups.get(key);
    if (!group) {
      group = { normalizedName: key, members: [] };
      groups.set(key, group);
    }
    group.members.push({
      id: r.id as string,
      name: r.name as string,
      createdAt: new Date(r.created_at as string),
      contacts: Number(r.contacts),
      leads: Number(r.leads),
      deals: Number(r.deals),
      partners: Number(r.partners),
      partnerLeads: Number(r.partner_leads),
      sites: Number(r.sites),
    });
  }
  return [...groups.values()];
}

/**
 * A deliberate refusal: `actionError` and the `merge_companies` binding pass the sentence on, where any
 * other error is scrubbed.
 */
export class CompanyError extends Error {}

/**
 * Every record pointing at a merged company is repointed, each merged name is kept as an alias of the
 * keeper, and the merged rows are deleted. Deliberately does not merge the companies' own columns: the
 * caller chose which row to keep, and overwriting its data cannot be undone. company_engagement is a
 * rollup; its rows cascade away and the worker recomputes them.
 */
export async function mergeCompanies(
  tx: DbOrTx,
  input: { keepId: string; mergeIds: string[] },
  actorUserId: string,
): Promise<{ merged: number }> {
  const mergeIds = [...new Set(input.mergeIds)].filter((id) => id !== input.keepId);
  if (mergeIds.length === 0) return { merged: 0 };

  const [keeper] = await tx
    .select()
    .from(companies)
    .where(eq(companies.id, input.keepId))
    .limit(1);
  if (!keeper) throw new CompanyError("Company not found.");

  // Locked for the check below; its last sentences say why.
  const losers = await tx
    .select()
    .from(companies)
    .where(inArray(companies.id, mergeIds))
    .for("update");
  if (losers.length !== mergeIds.length) throw new CompanyError("Company not found.");

  // A deal in the Pulse handoff stage is stamped with its company, and deals_pulse_fennec_company_stable_ck
  // will not let its company_id change, so the repoint below would roll the merge back with a database
  // error. Moving the stamp is no answer, since Pulse holds the merged-away id, so refuse here, before
  // anything is written. The lock on the merged-away rows makes this read enough: inserting a deal holds a
  // key-share lock on its company, so a deal being created commits first and is seen, and a later one fails
  // its foreign key. Without it, the DELETE's SET NULL would leave such a deal with no company, which the
  // CHECK accepts. An existing deal moved into the stage meanwhile is stopped by the CHECK.
  const inPulse = await tx
    .select({ title: deals.title, companyId: deals.companyId })
    .from(deals)
    .where(
      and(
        inArray(deals.companyId, [input.keepId, ...mergeIds]),
        isNotNull(deals.pulseFennecCompanyId),
      ),
    )
    .orderBy(asc(deals.createdAt));
  const pulseSides = new Set(inPulse.map((d) => d.companyId));
  const merging = [keeper, ...losers];
  // Duplicates often share their exact name, so a shared name carries its id.
  const label = (c: (typeof merging)[number]) =>
    merging.some((o) => o.id !== c.id && o.name === c.name) ? `${c.name} (${c.id})` : c.name;
  if (pulseSides.size > 1) {
    const names = merging.filter((c) => pulseSides.has(c.id)).map(label);
    throw new CompanyError(
      `${new Intl.ListFormat("en-GB").format(names)} each have an opportunity that entered ` +
        "the Pulse handoff stage, and an opportunity keeps its company from then on. " +
        "They cannot be merged.",
    );
  }
  const held = inPulse[0];
  if (held && held.companyId !== input.keepId) {
    const holder = label(losers.find((l) => l.id === held.companyId)!);
    throw new CompanyError(
      `The opportunity “${held.title}” entered the Pulse handoff stage under ${holder}, ` +
        `and an opportunity keeps its company from then on. Merge the other way round; keep ${holder}.`,
    );
  }

  const ids = sql.join(
    mergeIds.map((id) => sql`${id}`),
    sql`, `,
  );
  await tx.execute(
    sql`UPDATE documents SET status = 'retired', updated_at = now()
        WHERE kind = 'profile' AND status <> 'retired' AND company_id IN (${ids})
          AND id <> COALESCE(
            (SELECT k.id FROM documents k
             WHERE k.company_id = ${input.keepId} AND k.kind = 'profile' AND k.status <> 'retired'),
            (SELECT l.id FROM documents l
             WHERE l.company_id IN (${ids}) AND l.kind = 'profile' AND l.status <> 'retired'
             ORDER BY l.updated_at DESC, l.id LIMIT 1)
          )`,
  );
  for (const table of [
    sql`contacts`,
    sql`leads`,
    sql`deals`,
    sql`partners`,
    sql`partner_leads`,
    sql`acquisition_prospect_companies`,
    // A meeting's company is ON DELETE SET NULL: without this it would lose it.
    sql`discovery_meetings`,
    // These RESTRICT the company, so a merge that forgot them would fail at the delete below.
    sql`documents`,
    sql`decisions`,
  ]) {
    await tx.execute(
      sql`UPDATE ${table} SET company_id = ${input.keepId} WHERE company_id IN (${ids})`,
    );
  }
  await tx.execute(
    sql`UPDATE acquisition_campaign_prospects SET accepted_company_id = ${input.keepId}
        WHERE accepted_company_id IN (${ids})`,
  );
  // Where both companies had a current decision on a topic that takes one at a time, the later replaces the
  // earlier.
  await settleDecisions(tx, { scope: "company", companyId: input.keepId });
  // The documents' own timeline lines on a company with no deal follow them.
  await tx.execute(
    sql`UPDATE activities SET subject_id = ${input.keepId}
        WHERE subject_type = 'company' AND subject_id IN (${ids}) AND payload->>'source' = 'documents'`,
  );
  // `sites` is UNIQUE (company_id, name), so a blind repoint would abort the merge. Promote exactly one site
  // per name to the keeper, then fold every same-named site's people onto it before the delete cascades them
  // away. DISTINCT ON matters: a plain `NOT EXISTS (keeper has this name)` reads the statement's start
  // snapshot, so two merged companies with a "Head Office" would both pass and collide.
  await tx.execute(
    sql`UPDATE sites SET company_id = ${input.keepId}
        WHERE id IN (
          SELECT DISTINCT ON (s.name) s.id FROM sites s
          WHERE s.company_id IN (${ids})
            AND NOT EXISTS (
              SELECT 1 FROM sites k
              WHERE k.company_id = ${input.keepId} AND k.name = s.name
            )
          ORDER BY s.name, s.created_at
        )`,
  );
  // Every surviving name now exists on the keeper, so one statement covers both cases.
  await tx.execute(
    sql`INSERT INTO site_contacts (site_id, contact_id, added_by, created_at)
        SELECT k.id, sc.contact_id, sc.added_by, sc.created_at
        FROM site_contacts sc
        JOIN sites l ON l.id = sc.site_id AND l.company_id IN (${ids})
        JOIN sites k ON k.company_id = ${input.keepId} AND k.name = l.name
        ON CONFLICT DO NOTHING`,
  );

  // Minus any the keeper already has: the pair is unique.
  await tx.execute(
    sql`UPDATE company_aliases a SET company_id = ${input.keepId}
        WHERE a.company_id IN (${ids})
          AND NOT EXISTS (
            SELECT 1 FROM company_aliases k
            WHERE k.company_id = ${input.keepId} AND k.alias = a.alias
          )`,
  );

  // So re-importing the old spelling lands on the keeper.
  for (const loser of losers) {
    const alias = normalizeCompanyName(loser.name);
    if (!alias || alias === keeper.normalizedName) continue;
    await tx
      .insert(companyAliases)
      .values({ id: newId("cal"), alias, companyId: input.keepId, createdBy: actorUserId })
      .onConflictDoNothing({ target: [companyAliases.alias, companyAliases.companyId] });
  }

  // The milestone log counts once per company, so the merged companies' rows count for the keeper from now
  // on.
  await rekeyCompanies(tx, input.keepId, mergeIds);
  // Fields linking to a merged company link to the keeper.
  await relinkRelations(tx, "company", mergeIds, input.keepId, actorUserId);

  await tx.delete(companies).where(inArray(companies.id, mergeIds));

  await writeAudit(tx, {
    actorUserId,
    action: "company.merged",
    entityType: "company",
    entityId: input.keepId,
    before: { merged: losers.map((l) => ({ id: l.id, name: l.name })) },
    after: { id: keeper.id, name: keeper.name },
  });
  // Each merged company's client space is unlinked, and the keeper may have just become a client
  // (modules/library/events.ts).
  await announceMerge(tx, losers.map((l) => ({ id: l.id, name: l.name })), input.keepId);
  return { merged: losers.length };
}

const COMPANY_DEPENDANTS = [
  { table: sql`contacts`, words: "people" },
  { table: sql`leads`, words: "leads" },
  { table: sql`deals`, words: "opportunities" },
  { table: sql`partners`, words: "partners" },
  { table: sql`partner_leads`, words: "partnership leads" },
  { table: sql`discovery_meetings`, words: "meetings" },
  { table: sql`documents`, words: "documents" },
  { table: sql`decisions`, words: "decisions" },
] as const;

/**
 * Refused, naming them, while anything still stands on it: `mergeCompanies` keeps that history and a
 * delete would not. Its aliases, sites, rollups, tasks and timeline lines go with it, and custom fields
 * that linked to it are cleared. Audited with the row as it was.
 */
export async function deleteCompany(tx: DbOrTx, input: { companyId: string; actorUserId: string }): Promise<void> {
  const [company] = await tx.select().from(companies).where(eq(companies.id, input.companyId)).for("update");
  if (!company) throw new CompanyError("Company not found.");

  const held: string[] = [];
  for (const { table, words } of COMPANY_DEPENDANTS) {
    const [row] = await tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM ${table} WHERE company_id = ${company.id}`);
    if (row && Number(row.n) > 0) held.push(`${row.n} ${words}`);
  }
  if (held.length > 0) {
    throw new CompanyError(
      `${company.name} still has ${new Intl.ListFormat("en-GB").format(held)}. Merge it into the right company instead, ` +
        "or move them first: a deleted company takes nothing with it.",
    );
  }

  await tx.execute(sql`DELETE FROM tasks WHERE subject_type = 'company' AND subject_id = ${company.id}`);
  await tx.execute(sql`DELETE FROM activities WHERE subject_type = 'company' AND subject_id = ${company.id}`);
  await tx.delete(companies).where(eq(companies.id, company.id));
  await relinkRelations(tx, "company", [company.id], null, input.actorUserId);
  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "company.deleted",
    entityType: "company",
    entityId: company.id,
    before: { name: company.name, website: company.website, location: company.location },
  });
}
