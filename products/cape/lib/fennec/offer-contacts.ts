import { CAPE_CONTACTS_MAX } from "@codefox/shared/contracts/contact-lookup.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { contactsAdd } from "@codefox/shared/suite/fennec-messages.ts";
import { sql } from "drizzle-orm";
import { logAccess, type RequestMeta } from "@/lib/admin/access-log";
import { env, type Env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { fennecPeer } from "./settings";
import { CUSTOMERS } from "@/lib/place-names";

/**
 * Cape's saved people, offered to Fennec. While a client is linked to Fennec the people are Fennec's:
 * Cape shows no Contacts page and saves no new contact for that client. The ones saved before the link are sent to
 * Fennec once, when a manager presses it in Settings, and never by a timer. Fennec adds each person it does not have
 * and answers the contact it already had otherwise (`contact.add`); Cape notes that contact on its own row, so
 * a second press sends only what is left. Nothing of Cape's is changed or removed: the saved names keep naming callers.
 *
 * Only live contacts of clients whose link is on are offered, with their active numbers, name, company and email;
 * never the notes, which were written for Cape's own people.
 */
const OFFER_BUDGET_MS = 15_000;
/** One press sends at most this many people; a larger book takes another press. */
const MAX_PER_PRESS = 500;

type Opts = { env?: Env; fetchImpl?: typeof fetch };

const waiting = (tenantId: string) => sql`c.tenant_id = ${tenantId} AND c.archived_at IS NULL AND c.fennec_offered_at IS NULL
  AND EXISTS (SELECT 1 FROM fennec_links l WHERE l.client_id = c.client_id AND l.enabled)
  AND EXISTS (SELECT 1 FROM contact_numbers n WHERE n.contact_id = c.id AND n.active)`;

/** How many saved people of linked clients Fennec has not been offered. Zero while this server has no link. */
export async function savedPeopleToOffer(tenantId: string, e: Env = env()): Promise<number> {
  if (!fennecPeer(e)) return 0;
  const [row] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM contacts c WHERE ${waiting(tenantId)}`);
  return row?.n ?? 0;
}

/**
 * Whether nothing is left to do here for calls to reach Fennec: an account sends them, nobody has yet to decide about
 * another (an account switched off is a choice and counts as done), and no saved person is still to be offered. Null
 * while this server has no link, or has no account yet: there is no step to speak of.
 */
export async function callsReachFennec(e: Env = env()): Promise<boolean | null> {
  if (!fennecPeer(e)) return null;
  const tenants = await db.execute<{ id: string; on: number; undecided: number }>(sql`
    SELECT c.tenant_id AS id, count(*) FILTER (WHERE l.enabled)::int AS on, count(*) FILTER (WHERE l.client_id IS NULL)::int AS undecided
    FROM clients c LEFT JOIN fennec_links l ON l.client_id = c.id GROUP BY c.tenant_id`);
  if (tenants.length === 0) return null;
  if (tenants.some((t) => t.on === 0 || t.undecided > 0)) return false;
  return (await Promise.all(tenants.map((t) => savedPeopleToOffer(t.id, e)))).every((left) => left === 0);
}

export type OfferResult =
  | { ok: true; added: number; known: number; left: number }
  | { ok: false; status: number; code: string; message: string; added: number; known: number };

/** Offer what is waiting, twenty-five at a time, and say what Fennec did with them. */
export async function offerSavedPeople(tenantId: string, by: { userId: string; email: string; meta: RequestMeta }, opts: Opts = {}): Promise<OfferResult> {
  const e = opts.env ?? env();
  const peer = fennecPeer(e);
  if (!peer) return { ok: false, status: 409, code: "fennec_link_off", message: `This server is not linked to ${CUSTOMERS}.`, added: 0, known: 0 };
  let added = 0, known = 0;
  for (let sent = 0; sent < MAX_PER_PRESS; sent += CAPE_CONTACTS_MAX) {
    const people = await db.execute<{ id: string; name: string; company: string | null; email: string | null; numbers: string[] }>(sql`
      SELECT c.id, c.name, c.company, c.email,
        (SELECT array(SELECT n.e164 FROM contact_numbers n WHERE n.contact_id = c.id AND n.active ORDER BY n.position, n.e164 LIMIT 5)) AS numbers
      FROM contacts c WHERE ${waiting(tenantId)} ORDER BY c.created_at, c.id LIMIT ${CAPE_CONTACTS_MAX}`);
    if (!people.length) break;
    const answer = await askPeer(contactsAdd,
      { staffEmail: by.email, people: people.map(p => ({ ref: p.id, name: p.name.trim().slice(0, 200) || p.numbers[0]!,
        company: p.company?.trim().slice(0, 300) || null, email: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(p.email?.trim() ?? "") ? p.email!.trim() : null, numbers: p.numbers })) },
      { from: "cape", to: "fennec", peer, timeoutMs: OFFER_BUDGET_MS, fetchImpl: opts.fetchImpl });
    if (!answer.ok) {
      await log(by, { added, known, stopped: answer.why === "status" ? String(answer.status) : answer.why });
      return { ok: false, status: 502, code: "fennec_unreachable", added, known,
        message: answer.why === "status" && answer.status === 404 ? `This version of ${CUSTOMERS} is from before it took saved people. Update ${CUSTOMERS}, then try again.`
          : `${CUSTOMERS} did not take them. Try again in a moment.` };
    }
    const ours = new Set(people.map(p => p.id));
    const taken = answer.data.results.filter(r => ours.has(r.ref));
    // Fennec answered for none of them: stop, or the same people would be asked for ever.
    if (!taken.length) break;
    for (const r of taken) {
      await db.execute(sql`UPDATE contacts SET fennec_contact_id = ${r.contactId}, fennec_offered_at = clock_timestamp() WHERE id = ${r.ref} AND tenant_id = ${tenantId} AND fennec_offered_at IS NULL`);
      if (r.created) added += 1; else known += 1;
    }
  }
  await log(by, { added, known });
  return { ok: true, added, known, left: await savedPeopleToOffer(tenantId, e) };
}

const log = (by: { userId: string; meta: RequestMeta }, detail: Record<string, unknown>) =>
  logAccess(db, { userId: by.userId, action: "admin.fennec.offer_contacts", subject: "contacts", meta: by.meta, detail });
