import { and, asc, eq, ilike, inArray, or } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { companies, contacts, siteContacts, sites } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import type { SiteInput, SiteUpdate } from "./validation";

interface SiteContactRow {
  contactId: string;
  name: string;
  jobTitle: string | null;
}

export interface SiteRow {
  id: string;
  companyId: string;
  companyName: string;
  name: string;
  address: string | null;
  location: string | null;
  contacts: SiteContactRow[];
}

interface ContactSiteRow {
  siteId: string;
  siteName: string;
  address: string | null;
  location: string | null;
  companyId: string;
  companyName: string;
}

const personName = (first: string, last: string | null) => `${first} ${last ?? ""}`.trim();

/** Without `companyId`, every company's sites. Two queries, not one join: the contacts fan out per site. */
export async function listSites(
  db: DbOrTx,
  filters: { companyId?: string; query?: string; limit?: number; offset?: number } = {},
): Promise<SiteRow[]> {
  const q = filters.query?.trim();
  const where = and(
    filters.companyId ? eq(sites.companyId, filters.companyId) : undefined,
    q
      ? or(
          ilike(sites.name, `%${q}%`),
          ilike(sites.address, `%${q}%`),
          ilike(sites.location, `%${q}%`),
        )
      : undefined,
  );

  const rows = await db
    .select({
      id: sites.id,
      companyId: sites.companyId,
      companyName: companies.name,
      name: sites.name,
      address: sites.address,
      location: sites.location,
    })
    .from(sites)
    .innerJoin(companies, eq(companies.id, sites.companyId))
    .where(where)
    .orderBy(asc(sites.createdAt), asc(sites.id))
    .limit(filters.limit ?? 200)
    .offset(filters.offset ?? 0);
  if (rows.length === 0) return [];

  const members = await db
    .select({
      siteId: siteContacts.siteId,
      contactId: contacts.id,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      jobTitle: contacts.jobTitle,
    })
    .from(siteContacts)
    .innerJoin(contacts, eq(contacts.id, siteContacts.contactId))
    .where(
      inArray(
        siteContacts.siteId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(asc(contacts.firstName));

  const bySite = new Map<string, SiteContactRow[]>();
  for (const m of members) {
    const list = bySite.get(m.siteId) ?? [];
    list.push({
      contactId: m.contactId,
      name: personName(m.firstName, m.lastName),
      jobTitle: m.jobTitle,
    });
    bySite.set(m.siteId, list);
  }

  return rows.map((r) => ({ ...r, contacts: bySite.get(r.id) ?? [] }));
}

export async function listContactSites(db: DbOrTx, contactId: string): Promise<ContactSiteRow[]> {
  return db
    .select({
      siteId: sites.id,
      siteName: sites.name,
      address: sites.address,
      location: sites.location,
      companyId: companies.id,
      companyName: companies.name,
    })
    .from(siteContacts)
    .innerJoin(sites, eq(sites.id, siteContacts.siteId))
    .innerJoin(companies, eq(companies.id, sites.companyId))
    .where(eq(siteContacts.contactId, contactId))
    .orderBy(asc(sites.name));
}

/**
 * A deliberate refusal: `actionError` passes it to the form as written, while a driver error is hidden
 * behind a fallback.
 */
export class SiteError extends Error {}

export async function createSite(
  tx: DbOrTx,
  input: SiteInput & { companyId: string },
  actorUserId: string,
): Promise<{ siteId: string }> {
  const [company] = await tx
    .select({ id: companies.id })
    .from(companies)
    .where(eq(companies.id, input.companyId))
    .limit(1);
  if (!company) throw new SiteError("Company not found.");

  // The MCP tool's inputSchema is looser than the form's, so a blank name is refused here for both.
  const name = input.name.trim();
  if (!name) throw new SiteError("A site needs a name.");
  const id = newId("ste");
  const inserted = await tx
    .insert(sites)
    .values({
      id,
      companyId: input.companyId,
      name,
      address: input.address?.trim() || null,
      location: input.location?.trim() || null,
    })
    .onConflictDoNothing({ target: [sites.companyId, sites.name] })
    .returning({ id: sites.id });

  // The unique pair is the guard, so a double submit is a refusal rather than a second branch with the same
  // name.
  if (inserted.length === 0) throw new SiteError(`${name} is already a site on this company.`);

  await writeAudit(tx, {
    actorUserId,
    action: "site.created",
    entityType: "company",
    entityId: input.companyId,
    after: { siteId: id, name, address: input.address ?? null, location: input.location ?? null },
  });
  return { siteId: id };
}

export async function updateSite(
  tx: DbOrTx,
  siteId: string,
  patch: SiteUpdate,
  actorUserId: string,
): Promise<void> {
  const [before] = await tx.select().from(sites).where(eq(sites.id, siteId)).limit(1);
  if (!before) throw new SiteError("Site not found.");

  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (!name) throw new SiteError("A site needs a name.");
    // The unique pair would refuse it too, but as a driver error the form can only show as "Update failed".
    if (name !== before.name) {
      const [clash] = await tx
        .select({ id: sites.id })
        .from(sites)
        .where(and(eq(sites.companyId, before.companyId), eq(sites.name, name)))
        .limit(1);
      if (clash) throw new SiteError(`${name} is already a site on this company.`);
    }
  }

  await tx
    .update(sites)
    .set({
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.address !== undefined ? { address: patch.address.trim() || null } : {}),
      ...(patch.location !== undefined ? { location: patch.location.trim() || null } : {}),
      updatedAt: new Date(),
    })
    .where(eq(sites.id, siteId));

  await writeAudit(tx, {
    actorUserId,
    action: "site.updated",
    entityType: "company",
    entityId: before.companyId,
    before: { siteId, name: before.name },
    after: { siteId, ...patch },
  });
}

/** Its memberships cascade; the contacts themselves are untouched. */
export async function deleteSite(
  tx: DbOrTx,
  siteId: string,
  actorUserId: string,
): Promise<{ deleted: boolean }> {
  const [before] = await tx.select().from(sites).where(eq(sites.id, siteId)).limit(1);
  if (!before) return { deleted: false };

  await tx.delete(sites).where(eq(sites.id, siteId));
  await writeAudit(tx, {
    actorUserId,
    action: "site.deleted",
    entityType: "company",
    entityId: before.companyId,
    before: { siteId, name: before.name },
  });
  return { deleted: true };
}

/**
 * Idempotent, so an import or an MCP call can be re-run. The contact must already belong to the site's
 * company: one who does not is refused, never silently re-homed.
 */
export async function addSiteContact(
  tx: DbOrTx,
  input: { siteId: string; contactId: string; actorUserId: string },
): Promise<{ added: boolean }> {
  const [site] = await tx.select().from(sites).where(eq(sites.id, input.siteId)).limit(1);
  if (!site) throw new SiteError("Site not found.");

  const [contact] = await tx
    .select({ id: contacts.id, companyId: contacts.companyId })
    .from(contacts)
    .where(eq(contacts.id, input.contactId))
    .limit(1);
  if (!contact) throw new SiteError("Contact not found.");
  if (contact.companyId !== site.companyId) {
    throw new SiteError("That person is filed under a different company.");
  }

  const inserted = await tx
    .insert(siteContacts)
    .values({ siteId: input.siteId, contactId: input.contactId, addedBy: input.actorUserId })
    .onConflictDoNothing({ target: [siteContacts.siteId, siteContacts.contactId] })
    .returning({ siteId: siteContacts.siteId });
  if (inserted.length === 0) return { added: false };

  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "site.contact_added",
    entityType: "company",
    entityId: site.companyId,
    after: { siteId: site.id, siteName: site.name, contactId: input.contactId },
  });
  return { added: true };
}

/**
 * Call after any write that re-points `contacts.company_id`: a site's people must work for its company,
 * and `addSiteContact` only checks that when they are added. Writes the same audit row as
 * `removeSiteContact`.
 */
export async function pruneSiteContacts(
  tx: DbOrTx,
  input: { contactId: string; fromCompanyId: string; actorUserId: string },
): Promise<number> {
  const stale = await tx
    .delete(siteContacts)
    .where(
      and(
        eq(siteContacts.contactId, input.contactId),
        inArray(
          siteContacts.siteId,
          tx.select({ id: sites.id }).from(sites).where(eq(sites.companyId, input.fromCompanyId)),
        ),
      ),
    )
    .returning({ siteId: siteContacts.siteId });
  if (stale.length === 0) return 0;

  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "site.contact_removed",
    entityType: "company",
    entityId: input.fromCompanyId,
    before: {
      contactId: input.contactId,
      siteIds: stale.map((r) => r.siteId),
      reason: "contact moved to another company",
    },
  });
  return stale.length;
}

export async function removeSiteContact(
  tx: DbOrTx,
  input: { siteId: string; contactId: string; actorUserId: string },
): Promise<{ removed: boolean }> {
  const [site] = await tx.select().from(sites).where(eq(sites.id, input.siteId)).limit(1);
  if (!site) return { removed: false };

  const deleted = await tx
    .delete(siteContacts)
    .where(
      and(eq(siteContacts.siteId, input.siteId), eq(siteContacts.contactId, input.contactId)),
    )
    .returning({ siteId: siteContacts.siteId });
  if (deleted.length === 0) return { removed: false };

  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "site.contact_removed",
    entityType: "company",
    entityId: site.companyId,
    before: { siteId: site.id, siteName: site.name, contactId: input.contactId },
  });
  return { removed: true };
}
