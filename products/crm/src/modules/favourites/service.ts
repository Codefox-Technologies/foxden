import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { companies, contacts, deals, favourites, leads, partners } from "@/db/schema";
import { favouriteHref, favouriteKind, type Favourite, type FavouriteKind } from "./kinds";

export type { Favourite } from "./kinds";

/**
 * Favourites (Corwin, after Twenty): the records a person starred, at
 * the top of their own sidebar, in their own order. Private, so there is no
 * role check and no audit row, as with a pinned view. A record's id prefix
 * says what it is; a deleted record, or an archived person, is left out when
 * the list is read and so leaves the sidebar with no clean-up.
 */

/** A favourite change the service will not make, in a sentence for the person or agent who asked. */
export class FavouriteError extends Error {}

const personName = (first: string, last: string, email: string | null) => `${first} ${last}`.trim() || email || "Untitled";

/** Each id's name, for the ids that are still there to open: one select per kind present. */
async function namesOf(db: DbOrTx, ids: readonly string[]): Promise<Map<string, string>> {
  const of = (kind: FavouriteKind) => ids.filter((id) => favouriteKind(id) === kind);
  const [lead, contact, company, deal, partner] = (["lead", "contact", "company", "deal", "partner"] as const).map(of);
  const rows = await Promise.all([
    lead!.length
      ? db.select({ id: leads.id, first: contacts.firstName, last: contacts.lastName, email: contacts.email }).from(leads)
          .innerJoin(contacts, eq(contacts.id, leads.contactId)).where(inArray(leads.id, lead!))
          .then((r) => r.map((x) => [x.id, personName(x.first, x.last, x.email)] as const))
      : [],
    contact!.length
      ? db.select({ id: contacts.id, first: contacts.firstName, last: contacts.lastName, email: contacts.email }).from(contacts)
          .where(and(inArray(contacts.id, contact!), isNull(contacts.archivedAt)))
          .then((r) => r.map((x) => [x.id, personName(x.first, x.last, x.email)] as const))
      : [],
    company!.length ? db.select({ id: companies.id, name: companies.name }).from(companies).where(inArray(companies.id, company!)).then((r) => r.map((x) => [x.id, x.name] as const)) : [],
    deal!.length ? db.select({ id: deals.id, name: deals.title }).from(deals).where(inArray(deals.id, deal!)).then((r) => r.map((x) => [x.id, x.name] as const)) : [],
    partner!.length ? db.select({ id: partners.id, name: partners.name }).from(partners).where(inArray(partners.id, partner!)).then((r) => r.map((x) => [x.id, x.name] as const)) : [],
  ]);
  return new Map(rows.flat());
}

async function storedIds(db: DbOrTx, userId: string): Promise<string[]> {
  const rows = await db
    .select({ id: favourites.recordId })
    .from(favourites)
    .where(eq(favourites.userId, userId))
    .orderBy(asc(favourites.position), asc(favourites.createdAt));
  return rows.map((r) => r.id);
}

/** The person's favourites in their order, each still there to open. */
export async function listFavourites(db: DbOrTx, userId: string): Promise<Favourite[]> {
  const ids = await storedIds(db, userId);
  if (!ids.length) return [];
  const names = await namesOf(db, ids);
  return ids.flatMap((recordId) => {
    const kind = favouriteKind(recordId);
    const name = names.get(recordId);
    return kind && name !== undefined ? [{ recordId, kind, name, href: favouriteHref(kind, recordId) }] : [];
  });
}

export interface SetFavouriteInput {
  recordId: string;
  /** true (the default) stars it, false takes it off. */
  favourite?: boolean;
  /** Its place among their favourites, 1 first; past the end is last. */
  position?: number;
}

/** Star a record for the person, take it off, or move it to `position`. Returns their favourites. */
export async function setFavourite(db: DbOrTx, viewer: { id: string }, input: SetFavouriteInput): Promise<Favourite[]> {
  const { recordId } = input;
  if (typeof recordId !== "string" || !favouriteKind(recordId)) {
    throw new FavouriteError("recordId: send a lead (lead_…), contact (cnt_…), company (cmp_…), opportunity (dl_…) or partner (prt_…) id.");
  }
  if (input.favourite === false) {
    await db.delete(favourites).where(and(eq(favourites.userId, viewer.id), eq(favourites.recordId, recordId)));
    return listFavourites(db, viewer.id);
  }
  if (input.position !== undefined && (!Number.isInteger(input.position) || input.position < 1)) {
    throw new FavouriteError("position: send a whole number from 1, its place among your favourites.");
  }
  if (!(await namesOf(db, [recordId])).has(recordId)) throw new FavouriteError(`No record ${recordId} to star: it was deleted, archived or never existed.`);
  await db
    .insert(favourites)
    .values({
      userId: viewer.id,
      recordId,
      position: sql`(SELECT coalesce(max(${favourites.position}), 0) + 1 FROM ${favourites} WHERE ${favourites.userId} = ${viewer.id})`,
    })
    .onConflictDoNothing();
  if (input.position !== undefined) {
    const ids = (await storedIds(db, viewer.id)).filter((id) => id !== recordId);
    ids.splice(Math.min(input.position - 1, ids.length), 0, recordId);
    // ponytail: one update per favourite; a person keeps a handful.
    for (const [i, id] of ids.entries()) {
      await db.update(favourites).set({ position: i + 1 }).where(and(eq(favourites.userId, viewer.id), eq(favourites.recordId, id)));
    }
  }
  return listFavourites(db, viewer.id);
}
