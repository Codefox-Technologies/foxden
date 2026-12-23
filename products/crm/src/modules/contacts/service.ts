import { and, eq, ne } from "drizzle-orm";
import { relinkRelations } from "@/modules/custom-fields/service";
import { newId } from "@/common/ids";
import {
  normalizeCompanyName,
  normalizeEmail,
  normalizePhone,
} from "@/common/normalize";
import { features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { companies, companyAliases, contacts, users } from "@/db/schema";
import { allowNumbers, flaggedBy } from "@/modules/calls/blocked-numbers";
import { restoreUnsubscribe } from "@/modules/messaging/unsubscribe";
import { pruneSiteContacts } from "@/modules/companies/sites";
import { workDomain } from "@/modules/companies/website-from-email";
import {
  recordActivity,
  trackEvent,
  writeAudit,
} from "@/modules/activities/service";
import { relinkOrphanCalls } from "@/modules/calls/attribution";
import { enqueueJob } from "@/modules/jobs/service";
import { announceIfClient } from "@/modules/library/events";
import { rekeyLeads } from "@/modules/milestones/service";
import { resolveLeadSource, SettingsError } from "@/modules/settings/registry";
import { isOfferedOption } from "@/modules/settings/option-lists";
import { findDuplicate } from "./dedup";
import { DuplicateContactError } from "./dedup";
import {
  findByNormalizedIdentity,
  findCompanyByNormalizedName,
} from "./repository";
import type { ContactInput, ContactPatch } from "./validation";

/** Read verbatim by the forms and MCP. */

/**
 * The last 90 days of mail from every connected mailbox, once per provider that is on. Keep the Google
 * key, so a job already queued is not queued again.
 */
async function enqueueMailBackfill(tx: DbOrTx, contactId: string): Promise<void> {
  if (features.google()) {
    await enqueueJob(tx, "google.backfill_contact", { contactId }, { idempotencyKey: `backfill-contact:${contactId}` });
  }
  if (features.microsoft()) {
    await enqueueJob(tx, "microsoft.backfill_contact", { contactId }, { idempotencyKey: `ms-backfill-contact:${contactId}` });
  }
}

export class ContactError extends Error {}

interface UpsertResult {
  contactId: string;
  companyId: string | null;
  created: boolean;
}

export async function findOrCreateCompany(
  tx: DbOrTx,
  name: string,
  extra: { website?: string | null } = {},
): Promise<string> {
  const normalized = normalizeCompanyName(name);
  if (normalized) {
    const existing = await findCompanyByNormalizedName(tx, normalized);
    if (existing) return existing.id;
  }
  const id = newId("cmp");
  await tx.insert(companies).values({
    id,
    name: name.trim(),
    normalizedName: normalized,
    website: extra.website ?? null,
  });
  // Born with a website: scrape its brand kit off the critical path (free, no vendor credits).
  if (extra.website) await enqueueJob(tx, "company.brand_kit", { companyId: id });
  // With client documents in Library, a new client is told to it (modules/library/events.ts).
  await announceIfClient(tx, id);
  return id;
}

/**
 * A person's work domain may be the website of a company that has none; the brand-kit job decides
 * (website-from-email.ts). Once per company and domain, so an import of twenty colleagues reads the site
 * once.
 */
async function queueWebsiteFromPeople(tx: DbOrTx, companyId: string | null | undefined, email: string | null | undefined) {
  const domain = workDomain(email);
  if (!companyId || !domain) return;
  const [company] = await tx.select({ website: companies.website }).from(companies).where(eq(companies.id, companyId));
  if (!company || company.website) return;
  await enqueueJob(tx, "company.brand_kit", { companyId, fromPeople: true }, { idempotencyKey: `website-from-people:${companyId}:${domain}` });
}

/** By normalized email / E.164 phone. On merge, fills blanks but never overwrites user-entered data. */
export async function createOrMergeContact(
  tx: DbOrTx,
  input: ContactInput,
  // `attributeHistory` runs the retroactive call relink and mail backfill when a contact first gains a phone
  // or email. Off by default, so a bulk import does not enqueue a storm; the interactive single-add paths
  // pass true.
  // `onDuplicate` defaults to "merge" (fill blanks). "reject" runs the full identity check and throws a
  // DuplicateContactError on a hit, unless `allowDuplicate`, which inserts fresh and audits the decision.
  opts: {
    actorUserId?: string | null;
    attributeHistory?: boolean;
    onDuplicate?: "merge" | "reject";
    allowDuplicate?: boolean;
    /**
     * It belongs to the COMPANY rather than the contact. Only used when the company is created: an existing
     * company's site is never overwritten from an external form.
     */
    companyWebsite?: string | null;
  } = {},
): Promise<UpsertResult> {
  const normalizedEmail = normalizeEmail(input.email);
  const normalizedPhone = normalizePhone(input.phone);
  const leadSource = await resolveLeadSource(tx, input.leadSource);

  // Reject mode only: decide before touching anything.
  let overrideAudit: { matchedContactId: string; reason: string } | null = null;
  let flagAudit: { matchedContactId: string } | null = null;
  if (opts.onDuplicate === "reject") {
    const dup = await findDuplicate(tx, input);
    if (dup.verdict === "reject") {
      // Email and mobile are DB-enforced identities, so there is no "create anyway" for them. Only a fuzzy
      // person and company match can be overridden.
      if (!opts.allowDuplicate || dup.match.reason !== "person_company") {
        throw new DuplicateContactError(dup.match);
      }
      overrideAudit = { matchedContactId: dup.match.contactId, reason: dup.match.reason };
    } else if (dup.verdict === "flag") {
      flagAudit = { matchedContactId: dup.contactId };
    }
  }

  // In reject mode we never fold into an existing row: we reject or insert fresh.
  const existing =
    opts.onDuplicate === "reject"
      ? null
      : await findByNormalizedIdentity(tx, normalizedEmail, normalizedPhone);

  let companyId: string | null = null;
  if (input.companyName) {
    companyId = await findOrCreateCompany(tx, input.companyName, {
      website: opts.companyWebsite ?? undefined,
    });
  }

  if (existing) {
    const patch: Partial<typeof contacts.$inferInsert> = { updatedAt: new Date() };
    if (!existing.email && input.email) {
      patch.email = input.email;
      patch.normalizedEmail = normalizedEmail;
    }
    if (!existing.phone && input.phone) {
      patch.phone = input.phone;
      patch.normalizedPhone = normalizedPhone;
    }
    if (!existing.hqPhone && input.hqPhone) patch.hqPhone = input.hqPhone;
    if (!existing.directPhone && input.directPhone) patch.directPhone = input.directPhone;
    if (!existing.jobTitle && input.jobTitle) patch.jobTitle = input.jobTitle;
    if (!existing.linkedinUrl && input.linkedinUrl) patch.linkedinUrl = input.linkedinUrl;
    if (!existing.leadSource && leadSource) patch.leadSource = leadSource;
    if (!existing.vertical && input.vertical) patch.vertical = input.vertical;
    if (!existing.companySize && input.companySize) patch.companySize = input.companySize;
    if (!existing.location && input.location) patch.location = input.location;
    if (!existing.companyId && companyId) patch.companyId = companyId;
    if (existing.lastName === "" && input.lastName) patch.lastName = input.lastName;
    if (!existing.notes && input.notes) patch.notes = input.notes;
    // Do-Not-Call is a safety flag: only ever raise it, never clear a set one.
    if (input.doNotCall && !existing.doNotCall) patch.doNotCall = true;
    if (existing.archivedAt) patch.archivedAt = null;
    await tx.update(contacts).set(patch).where(eq(contacts.id, existing.id));
    await restoreUnsubscribe(tx, existing.id, patch.normalizedEmail);
    if (patch.companyId) await rekeyLeads(tx, { contactId: existing.id });
    // A lead that just gained a phone or email: pull in calls placed to that number before we knew them, and
    // backfill their mail.
    if (opts.attributeHistory) {
      if (patch.normalizedPhone) await relinkOrphanCalls(tx, existing.id, patch.normalizedPhone);
      if (patch.normalizedEmail) await enqueueMailBackfill(tx, existing.id);
    }
    const photoCompanyId = existing.companyId ?? companyId;
    if (photoCompanyId && !existing.avatarUrl && (patch.companyId || patch.lastName || patch.email)) {
      await tx.update(contacts).set({ avatarCheckedAt: null }).where(eq(contacts.id, existing.id));
      await enqueueJob(tx, "company.contact_photos", { companyId: photoCompanyId });
    }
    if (patch.companyId || patch.email) await queueWebsiteFromPeople(tx, photoCompanyId, patch.email ?? existing.email);
    return { contactId: existing.id, companyId: photoCompanyId, created: false };
  }

  const id = newId("cnt");
  await tx.insert(contacts).values({
    id,
    companyId,
    firstName: input.firstName.trim(),
    lastName: (input.lastName ?? "").trim(),
    email: input.email ?? null,
    normalizedEmail,
    phone: input.phone ?? null,
    normalizedPhone,
    hqPhone: input.hqPhone ?? null,
    directPhone: input.directPhone ?? null,
    jobTitle: input.jobTitle ?? null,
    linkedinUrl: input.linkedinUrl ?? null,
    // `||`: whitespace comes back from the guard as "", which means none.
    leadSource: leadSource || null,
    vertical: input.vertical ?? null,
    companySize: input.companySize ?? null,
    location: input.location ?? null,
    preferredLanguage: input.preferredLanguage,
    source: input.source,
    sourceDetail: input.sourceDetail ?? null,
    notes: input.notes ?? null,
    doNotCall: input.doNotCall ?? false,
  });
  // Every way of adding somebody comes through here: an address that said no before its person was deleted
  // still says it.
  await restoreUnsubscribe(tx, id, normalizedEmail);

  // So a "create anyway" (or a same-name colleague let through) is traceable to who and to which record.
  if (overrideAudit) {
    await writeAudit(tx, {
      actorUserId: opts.actorUserId ?? null,
      action: "contact.duplicate_override",
      entityType: "contact",
      entityId: id,
      after: overrideAudit,
    });
  } else if (flagAudit) {
    await writeAudit(tx, {
      actorUserId: opts.actorUserId ?? null,
      action: "contact.possible_duplicate",
      entityType: "contact",
      entityId: id,
      after: flagAudit,
    });
  }

  await recordActivity(tx, {
    kind: "system",
    subjectType: "contact",
    subjectId: id,
    actorUserId: opts.actorUserId ?? null,
    title: `Contact created (${input.source})`,
  });
  await trackEvent(tx, "contact_created", {
    contactId: id,
    payload: { source: input.source, sourceDetail: input.sourceDetail },
  });
  await enqueueJob(tx, "automation.evaluate", {
    trigger: "contact_created",
    contactId: id,
    source: input.source,
  });

  // Link calls placed to this number before the CRM knew them, and backfill their prior mail.
  if (opts.attributeHistory) {
    if (normalizedPhone) await relinkOrphanCalls(tx, id, normalizedPhone);
    if (normalizedEmail) await enqueueMailBackfill(tx, id);
  }

  if (companyId) await enqueueJob(tx, "company.contact_photos", { companyId });
  // No company, so no team page: only an email lookup could find a photo.
  else if (normalizedEmail) await enqueueJob(tx, "company.contact_photos", { contactId: id });
  await queueWebsiteFromPeople(tx, companyId, input.email);
  return { contactId: id, companyId, created: true };
}

export async function updateContact(
  tx: DbOrTx,
  id: string,
  patch: ContactPatch,
  actorUserId: string,
  // Runs the call relink and mail backfill when this update fills a blank phone or email. Interactive edits
  // pass true; bulk enrich leaves it off so it can't storm the worker.
  opts: { attributeHistory?: boolean } = {},
): Promise<void> {
  const before = (await tx.select().from(contacts).where(eq(contacts.id, id)).limit(1))[0];
  if (!before) throw new Error("Contact not found");
  const leadSource = await resolveLeadSource(tx, patch.leadSource, before.leadSource);
  // A language from the instance's list; the person's own stays, even once archived.
  if (patch.preferredLanguage !== undefined && patch.preferredLanguage !== before.preferredLanguage && !(await isOfferedOption(tx, "language", patch.preferredLanguage))) {
    throw new SettingsError(`“${patch.preferredLanguage}” is not a language on this instance's list; list_picklists names them.`);
  }

  const normalizedEmail = patch.email !== undefined ? normalizeEmail(patch.email) : undefined;
  const normalizedPhone = patch.phone !== undefined ? normalizePhone(patch.phone) : undefined;
  // An email and a mobile each belong to one person (unique indexes): said in words rather than as a bare
  // constraint violation.
  for (const [label, column, value, current, raw] of [
    ["email", contacts.normalizedEmail, normalizedEmail, before.normalizedEmail, patch.email],
    ["mobile", contacts.normalizedPhone, normalizedPhone, before.normalizedPhone, patch.phone],
  ] as const) {
    if (!value || value === current) continue;
    const holder = (
      await tx
        .select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName })
        .from(contacts)
        .where(and(eq(column, value), ne(contacts.id, id)))
        .limit(1)
    )[0];
    if (holder) {
      const name = [holder.firstName, holder.lastName].filter(Boolean).join(" ").trim() || holder.id;
      throw new ContactError(
        `${raw} is already the ${label} of ${name} (${holder.id}). ${label === "email" ? "An email" : "A mobile"} belongs to one person: ` +
          `take it off their record first${label === "mobile" ? ", or save it as this contact's direct line" : ""}.`,
      );
    }
  }

  let companyId: string | null | undefined;
  if (patch.companyName !== undefined) {
    companyId = patch.companyName ? await findOrCreateCompany(tx, patch.companyName) : null;
  }

  await tx
    .update(contacts)
    .set({
      ...(patch.firstName !== undefined ? { firstName: patch.firstName } : {}),
      ...(patch.lastName !== undefined ? { lastName: patch.lastName } : {}),
      ...(patch.email !== undefined ? { email: patch.email ?? null, normalizedEmail } : {}),
      ...(patch.phone !== undefined ? { phone: patch.phone ?? null, normalizedPhone } : {}),
      ...(patch.hqPhone !== undefined ? { hqPhone: patch.hqPhone ?? null } : {}),
      ...(patch.directPhone !== undefined ? { directPhone: patch.directPhone ?? null } : {}),
      ...(patch.jobTitle !== undefined ? { jobTitle: patch.jobTitle ?? null } : {}),
      ...(patch.linkedinUrl !== undefined ? { linkedinUrl: patch.linkedinUrl ?? null } : {}),
      // `|| null`, not `?? null`: "" is the form's blank option and has to land as NULL.
      ...(leadSource !== undefined ? { leadSource: leadSource || null } : {}),
      ...(patch.vertical !== undefined ? { vertical: patch.vertical ?? null } : {}),
      ...(patch.companySize !== undefined ? { companySize: patch.companySize || null } : {}),
      ...(patch.location !== undefined ? { location: patch.location ?? null } : {}),
      ...(patch.preferredLanguage !== undefined
        ? { preferredLanguage: patch.preferredLanguage }
        : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes ?? null } : {}),
      ...(patch.doNotCall !== undefined ? { doNotCall: patch.doNotCall } : {}),
      ...(companyId !== undefined ? { companyId } : {}),
      updatedAt: new Date(),
    })
    .where(eq(contacts.id, id));
  await restoreUnsubscribe(tx, id, normalizedEmail);
  // Allowing calls again covers a refusal Cape sent for a line of their own, never the switchboard they
  // share.
  if (patch.doNotCall === false) await allowCalls(tx, [patch.phone ?? before.phone, patch.directPhone ?? before.directPhone], actorUserId, id);

  const photoCompanyId = companyId === undefined ? before.companyId : companyId;
  const emailChanged = patch.email !== undefined && normalizedEmail !== before.normalizedEmail;
  // A Gravatar photo is the old address's, not this one's.
  const staleGravatar = emailChanged && before.avatarSource?.method === "gravatar";
  if (staleGravatar) await tx.update(contacts).set({ avatarUrl: null, avatarSource: null }).where(eq(contacts.id, id));
  const photoIdentityChanged =
    (patch.firstName !== undefined && patch.firstName !== before.firstName) ||
    (patch.lastName !== undefined && patch.lastName !== before.lastName) ||
    (companyId !== undefined && companyId !== before.companyId) ||
    emailChanged;
  if ((!before.avatarUrl || staleGravatar) && photoIdentityChanged && (photoCompanyId || normalizedEmail)) {
    await tx.update(contacts).set({ avatarCheckedAt: null }).where(eq(contacts.id, id));
    await enqueueJob(tx, "company.contact_photos", photoCompanyId ? { companyId: photoCompanyId, actorUserId } : { contactId: id, actorUserId });
  }
  if (emailChanged || (companyId !== undefined && companyId !== before.companyId)) {
    await queueWebsiteFromPeople(tx, photoCompanyId, patch.email !== undefined ? patch.email : before.email);
  }

  // Their old employer's sites are not theirs any more (`pruneSiteContacts`). Every way a contact changes
  // company comes through here.
  if (companyId !== undefined && before.companyId && companyId !== before.companyId) {
    await pruneSiteContacts(tx, { contactId: id, fromCompanyId: before.companyId, actorUserId });
  }
  // Their leads with no company of their own now count for this one in the milestone log, rows already
  // written included.
  if (companyId) await rekeyLeads(tx, { contactId: id });

  await writeAudit(tx, {
    actorUserId,
    action: "contact.updated",
    entityType: "contact",
    entityId: id,
    before: { email: before.email, phone: before.phone, firstName: before.firstName, lastName: before.lastName },
    after: { ...patch, ...(leadSource !== undefined ? { leadSource } : {}) },
  });

  // Opt-in so bulk enrich can't storm the worker; guarded on the field having been blank, so ordinary edits
  // are a no-op.
  if (opts.attributeHistory) {
    if (!before.phone && normalizedPhone) await relinkOrphanCalls(tx, id, normalizedPhone);
    if (!before.email && normalizedEmail) await enqueueMailBackfill(tx, id);
  }
}

/** Lifts the refusal that covers everyone on the switchboard. */
export async function allowSwitchboard(tx: DbOrTx, contactId: string, actorUserId: string): Promise<void> {
  const [contact] = await tx.select({ hqPhone: contacts.hqPhone }).from(contacts).where(eq(contacts.id, contactId)).limit(1);
  if (!contact) throw new ContactError("Contact not found");
  await allowCalls(tx, [contact.hqPhone], actorUserId);
}

/** A data provider's flag is lifted only by somebody who can manage Fennec, whichever way it is asked. */
async function allowCalls(tx: DbOrTx, numbers: Array<string | null>, actorUserId: string, contactId?: string): Promise<void> {
  const provider = await flaggedBy(tx, numbers, contactId ?? "");
  if (provider) {
    const [actor] = await tx.select({ role: users.role }).from(users).where(eq(users.id, actorUserId)).limit(1);
    if (actor?.role !== "admin") throw new ContactError(`A data provider (${provider}) flagged this number as do not call. Somebody who can manage Fennec can allow calls.`);
  }
  await allowNumbers(tx, numbers, actorUserId, contactId);
}

/**
 * Stored NORMALIZED so it collides with an incoming name the way dedup layer 4 looks it up. Idempotent.
 * Admin-gated at the call site.
 */
export async function addCompanyAlias(
  tx: DbOrTx,
  input: { alias: string; companyId: string },
  actorUserId: string,
): Promise<{ id: string | null; created: boolean }> {
  const alias = normalizeCompanyName(input.alias);
  if (!alias) throw new Error("Alias must contain at least one letter or number.");
  const [company] = await tx
    .select({ id: companies.id })
    .from(companies)
    .where(eq(companies.id, input.companyId))
    .limit(1);
  if (!company) throw new Error("Company not found.");
  const [row] = await tx
    .insert(companyAliases)
    .values({ id: newId("cal"), alias, companyId: input.companyId, createdBy: actorUserId })
    .onConflictDoNothing({ target: [companyAliases.alias, companyAliases.companyId] })
    .returning({ id: companyAliases.id });
  if (!row) return { id: null, created: false };
  await writeAudit(tx, {
    actorUserId,
    action: "company_alias.added",
    entityType: "company_alias",
    entityId: row.id,
    after: { alias, companyId: input.companyId },
  });
  return { id: row.id, created: true };
}

/** Keyed on the (normalized alias, company) pair. Throws when it isn't there. Admin-gated at the call site. */
export async function removeCompanyAlias(
  tx: DbOrTx,
  input: { alias: string; companyId: string },
  actorUserId: string,
): Promise<void> {
  const alias = normalizeCompanyName(input.alias);
  if (!alias) throw new Error("Alias must contain at least one letter or number.");
  const [row] = await tx
    .delete(companyAliases)
    .where(and(eq(companyAliases.alias, alias), eq(companyAliases.companyId, input.companyId)))
    .returning({ id: companyAliases.id });
  if (!row) throw new Error("Company alias not found.");
  await writeAudit(tx, {
    actorUserId,
    action: "company_alias.removed",
    entityType: "company_alias",
    entityId: row.id,
    before: { alias, companyId: input.companyId },
  });
}

export async function archiveContact(
  tx: DbOrTx,
  id: string,
  actorUserId: string,
): Promise<void> {
  await tx
    .update(contacts)
    .set({ archivedAt: new Date(), updatedAt: new Date() })
    .where(eq(contacts.id, id));
  // Fields linking to them are cleared, as for a deleted record; unarchiving does not bring them back.
  await relinkRelations(tx, "contact", [id], null, actorUserId);
  await writeAudit(tx, {
    actorUserId,
    action: "contact.archived",
    entityType: "contact",
    entityId: id,
  });
}

export async function unarchiveContact(
  tx: DbOrTx,
  id: string,
  actorUserId: string,
): Promise<void> {
  const [row] = await tx
    .update(contacts)
    .set({ archivedAt: null, updatedAt: new Date() })
    .where(eq(contacts.id, id))
    .returning({ id: contacts.id });
  if (!row) throw new Error("Contact not found");
  await writeAudit(tx, {
    actorUserId,
    action: "contact.unarchived",
    entityType: "contact",
    entityId: id,
  });
}
