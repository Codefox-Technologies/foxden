import { and, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { env } from "@/config/env";
import { contacts, deals, leads } from "@/db/schema";
import {
  calendarSearchEvents,
  gmailRecentWindow,
  gmailSearchMessages,
  peoplePhotoByEmail,
} from "./google-api";
import { getAccessToken } from "./connection";
import { getSettings } from "@/modules/settings/registry";
import { mockSearchEvents, mockSearchMessages, mockSelfAddresses } from "./mock";
import { computeSignals, withTtlCache } from "./signals";
import type {
  CalendarEvent,
  GooglePerson,
  MessagePage,
  RelationshipSignals,
  SearchEventsOpts,
  SearchMessagesOpts,
} from "./types";

/**
 * Provider dispatch: every feature works against GOOGLE_PROVIDER=mock
 * (deterministic sample data, no cloud setup) and =google (real APIs
 * through the caller's connected account). Same shapes either way.
 */

export function providerName(): "mock" | "google" | "off" {
  return env().GOOGLE_PROVIDER;
}

/** The deal's people (its contact) — passed to providers for relevance. */
export async function dealPeople(tx: DbOrTx, dealId: string): Promise<GooglePerson[]> {
  const row = (
    await tx
      .select({
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        email: contacts.email,
      })
      .from(deals)
      .innerJoin(contacts, eq(deals.contactId, contacts.id))
      .where(eq(deals.id, dealId))
      .limit(1)
  )[0];
  if (!row?.email) return [];
  return [{ name: `${row.firstName} ${row.lastName}`.trim(), email: row.email }];
}

/** Every non-archived contact at a company that has an email — "the whole company". */
export async function companyPeople(tx: DbOrTx, companyId: string): Promise<GooglePerson[]> {
  const rows = await tx
    .select({
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
    })
    .from(contacts)
    .where(and(eq(contacts.companyId, companyId), isNull(contacts.archivedAt)));
  return rows
    .filter((r): r is typeof r & { email: string } => Boolean(r.email))
    .map((r) => ({ name: `${r.firstName} ${r.lastName}`.trim(), email: r.email }));
}

/**
 * A lead's people for the Gmail panel: the **whole company** when the lead is
 * tied to one (so a rep sees every thread with anyone at that company), else
 * just the lead's own contact. The lead's own contact is always included.
 */
export async function leadPeople(tx: DbOrTx, leadId: string): Promise<GooglePerson[]> {
  const row = (
    await tx
      .select({
        companyId: leads.companyId,
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        email: contacts.email,
      })
      .from(leads)
      .innerJoin(contacts, eq(leads.contactId, contacts.id))
      .where(eq(leads.id, leadId))
      .limit(1)
  )[0];
  if (!row) return [];
  const selfEmail = row.email ?? null;
  const self: GooglePerson | null = selfEmail
    ? { name: `${row.firstName} ${row.lastName}`.trim(), email: selfEmail }
    : null;
  if (!row.companyId) return self ? [self] : [];

  const people = await companyPeople(tx, row.companyId);
  if (
    self &&
    selfEmail &&
    !people.some((p) => (p.email ?? "").toLowerCase() === selfEmail.toLowerCase())
  ) {
    people.push(self);
  }
  return people;
}

/**
 * A contact's people for the Gmail panel: the whole company when they belong
 * to one (mirrors leadPeople), else just themselves. Contacts without an
 * email still resolve to their company's people.
 */
export async function contactPeople(tx: DbOrTx, contactId: string): Promise<GooglePerson[]> {
  const row = (
    await tx
      .select({
        companyId: contacts.companyId,
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        email: contacts.email,
      })
      .from(contacts)
      .where(eq(contacts.id, contactId))
      .limit(1)
  )[0];
  if (!row) return [];
  const selfEmail = row.email ?? null;
  const self: GooglePerson | null = selfEmail
    ? { name: `${row.firstName} ${row.lastName}`.trim(), email: selfEmail }
    : null;
  if (!row.companyId) return self ? [self] : [];
  const people = await companyPeople(tx, row.companyId);
  if (
    self &&
    selfEmail &&
    !people.some((p) => (p.email ?? "").toLowerCase() === selfEmail.toLowerCase())
  ) {
    people.push(self);
  }
  return people;
}

/**
 * Resolve the people (and a stable cache key) for a Gmail-panel subject — a
 * deal, a lead, or a contact. Returns null when no id is given. Shared by the
 * messages / events / signals routes so every panel goes through one path.
 */
export async function peopleForSubject(
  tx: DbOrTx,
  subject: { dealId?: string | null; leadId?: string | null; contactId?: string | null },
): Promise<{ people: GooglePerson[]; subjectKey: string } | null> {
  if (subject.dealId) {
    return { people: await dealPeople(tx, subject.dealId), subjectKey: `deal:${subject.dealId}` };
  }
  if (subject.leadId) {
    return { people: await leadPeople(tx, subject.leadId), subjectKey: `lead:${subject.leadId}` };
  }
  if (subject.contactId) {
    return {
      people: await contactPeople(tx, subject.contactId),
      subjectKey: `contact:${subject.contactId}`,
    };
  }
  return null;
}

export async function searchMessages(
  tx: DbOrTx,
  userId: string,
  opts: SearchMessagesOpts,
): Promise<MessagePage> {
  if (providerName() === "mock") return mockSearchMessages(opts);
  const { accessToken, accountEmail } = await getAccessToken(tx, userId);
  return gmailSearchMessages(accessToken, accountEmail, opts);
}

export async function searchEvents(
  tx: DbOrTx,
  userId: string,
  opts: SearchEventsOpts,
): Promise<CalendarEvent[]> {
  if (providerName() === "mock") return mockSearchEvents(opts);
  const { accessToken } = await getAccessToken(tx, userId);
  return calendarSearchEvents(accessToken, opts);
}

/** Mailbox relationship signals for a deal's contact (15-min TTL cache). */
export async function relationshipSignals(
  tx: DbOrTx,
  userId: string,
  subjectKey: string,
  people: GooglePerson[],
): Promise<RelationshipSignals> {
  const { engagementScore, engagementBands } = await getSettings(tx);
  const weights = engagementScore;
  // The panel's badge reads the team's bands (`engagement_bands`), as Reports' Engagement tab does.
  const banded = (signals: RelationshipSignals) => ({ ...signals, bands: engagementBands });
  return withTtlCache(`signals:${userId}:${subjectKey}`, 15 * 60_000, async () => {
    if (providerName() === "mock") {
      const page = mockSearchMessages({ people, limit: 100 });
      return banded(computeSignals(page.items, mockSelfAddresses(), new Date(), weights));
    }
    const { accessToken, accountEmail } = await getAccessToken(tx, userId);
    const emails = people.map((p) => p.email).filter((e): e is string => Boolean(e));
    const messages = await gmailRecentWindow(accessToken, { emails });
    const self = new Set<string>(accountEmail ? [accountEmail.toLowerCase()] : []);
    return banded(computeSignals(messages, self, new Date(), weights));
  });
}

/**
 * People-API photo backfill: fill `contacts.avatar_url` for contacts
 * that have an email but no photo yet. Returns how many were updated.
 * Real provider only — the mock has no directory.
 */
export async function importContactPhotos(tx: DbOrTx, userId: string): Promise<number> {
  if (providerName() !== "google") return 0;
  const { accessToken } = await getAccessToken(tx, userId);
  return fillContactPhotos(tx, (email) => peoplePhotoByEmail(accessToken, email));
}

/** Give each contact with an email and no photo the one `lookup` finds. Never replaces a photo. */
export async function fillContactPhotos(tx: DbOrTx, lookup: (email: string) => Promise<string | null>): Promise<number> {
  const rows = await tx
    .select({ id: contacts.id, email: contacts.email })
    .from(contacts)
    .where(isNull(contacts.avatarUrl))
    .limit(500);
  let updated = 0;
  for (const row of rows) {
    if (!row.email) continue;
    const url = await lookup(row.email);
    if (url) {
      const written = await tx
        .update(contacts)
        .set({ avatarUrl: url, updatedAt: new Date() })
        .where(and(eq(contacts.id, row.id), isNull(contacts.avatarUrl)))
        .returning({ id: contacts.id });
      updated += written.length;
    }
  }
  return updated;
}
