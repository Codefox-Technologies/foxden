import { and, desc, eq, ilike, isNull, or, sql, type Column, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { companies, contacts, deals, partners, pipelineStages, tasks } from "@/db/schema";
import { phoneMatches, phoneQuery } from "@/modules/search/phone";

/**
 * The palette's record search: people, opportunities, companies, partners and
 * open tasks in one round trip, for `/api/search`.
 *
 * "Smart" means three things a plain `ILIKE '%q%'` does not do:
 *
 * - **Every word has to land, in any field.** "sara acme" finds Sara at Acme,
 *   though neither column holds both words.
 * - **A typo still finds it.** pg_trgm's `word_similarity` (installed by
 *   migration 0055 for company matching) catches "acqusition" and "Mohamad",
 *   and ranks the whole list — a word-start hit first, then the closest.
 * - **A phone number is digits.** "+44 20 7946" or a local "020 7946" finds
 *   the contact whatever spacing either side used (`phoneMatches`).
 *
 * Fennec records are org-visible by design, so there is
 * no viewer filter here: anyone signed in sees what the list pages show.
 */

export type SearchPerson = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  jobTitle: string | null;
  linkedinUrl: string | null;
  companyId: string | null;
  companyName: string | null;
  openDeals: number;
  /** Has ever had an opportunity: a Contact. Otherwise a Lead (CLAUDE.md, Lead/Contact classification). */
  converted: boolean;
  leadId: string | null;
  leadStatus: string | null;
  /**
   * `leadStatus` as this instance names it. Filled in by `/api/search`, which
   * has the workspace's settings and the message catalogue to hand; an MCP
   * caller reads the slug.
   */
  leadStage?: string;
};

export type SearchDeal = {
  id: string;
  title: string;
  status: string;
  stageName: string;
  valueCentimes: string | null;
  currency: string;
  contactId: string;
  contactName: string;
  companyId: string | null;
  companyName: string | null;
};

export type SearchCompany = {
  id: string;
  name: string;
  website: string | null;
  location: string | null;
  openDeals: number;
};

export type SearchPartner = { id: string; name: string; status: string };

export type SearchTask = { id: string; title: string; dueAt: string | null; href: string };

export type SearchResults = {
  people: SearchPerson[];
  deals: SearchDeal[];
  companies: SearchCompany[];
  partners: SearchPartner[];
  tasks: SearchTask[];
};

/** The three numbers a contact carries; only `phone` is normalized (CLAUDE.md). */
const CONTACT_NUMBERS = [contacts.phone, contacts.directPhone, contacts.hqPhone];

/** Below this `word_similarity`, a word that matched no field outright is noise, not a typo. */
const TYPO_THRESHOLD = 0.45;

type ParsedQuery = { phrase: string; words: string[]; digits: string | null };

/** Split a query into what each matcher needs. Null when there is nothing to search for. */
export function parseQuery(raw: string): ParsedQuery | null {
  const phrase = raw.trim().replace(/\s+/g, " ").slice(0, 100);
  if (phrase.length < 2) return null;
  const words = [...new Set(phrase.toLowerCase().split(" "))].slice(0, 5);
  return { phrase, words, digits: phoneQuery(phrase) };
}

/** `%`, `_` and `\` are ILIKE wildcards; a query is text. */
const like = (word: string) => `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * Every word lands somewhere: inside a field, or within a typo of a word in
 * the haystack. Per word, not per phrase — a phrase-level similarity lets one
 * exact word carry a wrong one through ("sara nobodyinc" finding Sara).
 */
function matches(q: ParsedQuery, fields: (Column | SQL)[], haystack: SQL, extra: (SQL | undefined)[] = []): SQL {
  const everyWord = and(
    ...q.words.map((word) =>
      or(...fields.map((field) => ilike(field, like(word))), sql`word_similarity(${word}, ${haystack}) >= ${TYPO_THRESHOLD}`),
    ),
  );
  return or(everyWord, ...extra)!;
}

/** Closest first; a haystack that starts with the phrase beats one that merely contains it. */
const score = (q: ParsedQuery, haystack: SQL) =>
  sql`(word_similarity(${q.phrase}, ${haystack}) + case when ${haystack} ilike ${like(q.phrase).slice(1)} then 1 else 0 end)`;

const text = (column: Column | SQL) => sql`coalesce(${column}, '')`;

export async function searchRecords(
  db: DbOrTx,
  raw: string,
  { limit = 6, partners: withPartners = true }: { limit?: number; partners?: boolean } = {},
): Promise<SearchResults> {
  const q = parseQuery(raw);
  if (!q) return { people: [], deals: [], companies: [], partners: [], tasks: [] };

  const fullName = sql`(${text(contacts.firstName)} || ' ' || ${text(contacts.lastName)})`;
  const personHay = sql`(${fullName} || ' ' || ${text(contacts.email)} || ' ' || ${text(companies.name)})`;
  const dealHay = sql`(${deals.title} || ' ' || ${fullName} || ' ' || ${text(companies.name)})`;
  const companyHay = sql`(${companies.name} || ' ' || ${text(companies.website)})`;

  const [people, dealRows, companyRows, partnerRows, taskRows] = await Promise.all([
    db
      .select({
        id: contacts.id,
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        email: contacts.email,
        phone: contacts.phone,
        jobTitle: contacts.jobTitle,
        linkedinUrl: contacts.linkedinUrl,
        companyId: contacts.companyId,
        companyName: companies.name,
        openDeals: sql<number>`(SELECT count(*)::int FROM deals d WHERE d.contact_id = ${contacts}.id AND d.status = 'open')`,
        converted: sql<boolean>`EXISTS (SELECT 1 FROM deals d WHERE d.contact_id = ${contacts}.id)`,
        lead: sql<string | null>`(SELECT l.id || ':' || l.status FROM leads l WHERE l.contact_id = ${contacts}.id ORDER BY l.created_at DESC LIMIT 1)`,
      })
      .from(contacts)
      .leftJoin(companies, eq(companies.id, contacts.companyId))
      .where(
        and(
          isNull(contacts.archivedAt),
          matches(
            q,
            [fullName, text(contacts.email), text(companies.name), text(contacts.jobTitle)],
            personHay,
            q.digits ? phoneMatches(q.digits, CONTACT_NUMBERS, contacts.normalizedPhone) : [],
          ),
        ),
      )
      .orderBy(desc(score(q, personHay)), desc(contacts.updatedAt))
      .limit(limit),
    db
      .select({
        id: deals.id,
        title: deals.title,
        status: deals.status,
        stageName: pipelineStages.name,
        valueCentimes: deals.valueCentimes,
        currency: deals.currency,
        contactId: contacts.id,
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        companyId: deals.companyId,
        companyName: companies.name,
      })
      .from(deals)
      .innerJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
      .innerJoin(contacts, eq(contacts.id, deals.contactId))
      .leftJoin(companies, eq(companies.id, deals.companyId))
      .where(matches(q, [deals.title, fullName, text(companies.name)], dealHay))
      // Open work before history: a won deal from last year should not bury this week's.
      .orderBy(sql`${deals.status} = 'open' desc`, desc(score(q, dealHay)), desc(deals.updatedAt))
      .limit(limit),
    db
      .select({
        id: companies.id,
        name: companies.name,
        website: companies.website,
        location: companies.location,
        openDeals: sql<number>`(SELECT count(*)::int FROM deals d WHERE d.company_id = ${companies}.id AND d.status = 'open')`,
      })
      .from(companies)
      .where(matches(q, [companies.name, text(companies.website)], companyHay))
      .orderBy(desc(score(q, companyHay)), desc(companies.updatedAt))
      .limit(limit),
    // An instance with the partners module off has no partner pages to open.
    withPartners
      ? db
          .select({ id: partners.id, name: partners.name, status: partners.status })
          .from(partners)
          .where(matches(q, [partners.name], sql`${partners.name}`))
          .orderBy(desc(score(q, sql`${partners.name}`)))
          .limit(limit)
      : [],
    db
      .select({ id: tasks.id, title: tasks.title, dueAt: tasks.dueAt })
      .from(tasks)
      .where(and(and(isNull(tasks.completedAt),isNull(tasks.dismissedAt)), matches(q, [tasks.title], sql`${tasks.title}`)))
      .orderBy(desc(score(q, sql`${tasks.title}`)), sql`${tasks.dueAt} asc nulls last`)
      .limit(limit),
  ]);

  return {
    people: people.map(({ firstName, lastName, lead, ...p }) => {
      const [leadId, leadStatus] = lead ? lead.split(":") : [null, null];
      return { ...p, name: personName(firstName, lastName, p.email), leadId: leadId ?? null, leadStatus: leadStatus ?? null };
    }),
    deals: dealRows.map(({ firstName, lastName, valueCentimes, ...d }) => ({
      ...d,
      valueCentimes: valueCentimes?.toString() ?? null,
      contactName: personName(firstName, lastName, null),
    })),
    companies: companyRows,
    partners: partnerRows,
    tasks: taskRows.map((t) => ({
      id: t.id,
      title: t.title,
      dueAt: t.dueAt?.toISOString() ?? null,
      // Its own page, which names the record it is for and links there.
      href: `/tasks/${t.id}`,
    })),
  };
}

function personName(first: string | null, last: string | null, email: string | null): string {
  return [first, last].filter(Boolean).join(" ") || email || "Unnamed";
}
