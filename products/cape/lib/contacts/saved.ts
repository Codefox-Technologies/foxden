import { sql, type SQL } from "drizzle-orm";
import type { ContactRef } from "./contacts";

/**
 * The live contact saved on a number of one client, or null; never another client's. A number is on at most one live contact of a client
 * (`contact_numbers_one_contact`). Its own file so the calls read can use it without a circular import.
 */
export const savedContactSql = (clientId: SQL, e164: SQL) => sql`(SELECT json_build_object('id', ct.id, 'name', ct.name, 'company', ct.company, 'clientId', ct.client_id)
  FROM contact_numbers sn JOIN contacts ct ON ct.id = sn.contact_id WHERE sn.active AND sn.client_id = ${clientId} AND sn.e164 = ${e164} LIMIT 1)`;

export const savedContactMatchSql = (clientId: SQL, e164: SQL, like: string) => sql`EXISTS (SELECT 1 FROM contact_numbers sn JOIN contacts ct ON ct.id = sn.contact_id
  WHERE sn.active AND sn.client_id = ${clientId} AND sn.e164 = ${e164} AND (ct.name ILIKE ${like} OR ct.company ILIKE ${like}))`;

export type SavedContact = ContactRef | null;
