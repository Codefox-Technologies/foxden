import { sql, type SQL } from "drizzle-orm";
import {
  COUNTRIES,
  COUNTRY_KEYS,
  COUNTRY_NAMES,
  REGION_KEYS,
  REGION_NAMES,
  TIME_ZONE_KEYS,
  TIME_ZONE_NAMES,
  UNKNOWN,
} from "@/common/countries";
import type { BuiltinField, ObjectKey } from "./catalog";

/**
 * Country, region and time zone, worked out in SQL at read time and never copied onto records, so fixing a
 * company's location moves every number under it. First answer wins: the record's own `location`; its
 * company's `location`; then a phone number's country code. A company falls back to its newest lead that
 * names a country. A lead is its person, then its company. An opportunity asks its company before its
 * person. A call is its person's, else the number's, else its opportunity's. An activity is its person's,
 * else its opportunity's, else its company's. What none places is Unknown and is counted. Only constants
 * from `common/countries.ts`, never input, may be written in here as SQL literals.
 */

const literal = (value: string) => {
  if (value.includes("'")) throw new Error(`geo: ${value} cannot be a literal`);
  return `'${value}'`;
};

const array = (values: string[]) => `ARRAY[${values.map(literal).join(",")}]::text[]`;

/**
 * NULL when it names no country. Lower-cased, with non-letters turned to single spaces and a space at each
 * end, so a name is matched whole. LIKE, not a regular expression per country: Postgres caches 32 compiled
 * expressions, and seventy recompiled on every row take seconds.
 */
const fromText = (text: string) =>
  `(SELECT CASE ${COUNTRIES.map(
    (c) =>
      `WHEN geo_t.n LIKE ANY (${array(c.words.map((w) => `% ${w} %`))})${c.exact.length ? ` OR geo_t.n = ANY (${array(c.exact.map((w) => ` ${w} `))})` : ""} THEN ${literal(c.code)}`,
  ).join(" ")} END FROM (SELECT ' ' || btrim(regexp_replace(lower(${text}), '[^[:alpha:]]+', ' ', 'g')) || ' ' AS geo_t_n) geo_t(n))`;

const BY_LONGEST_CODE = COUNTRIES.filter((c) => c.phone).sort((a, b) => b.phone!.length - a.phone!.length);

/** "+44 7700…" or "0044…"; NULL for a national number, which says nothing. */
const fromPhone = (number: string) =>
  `(SELECT CASE ${BY_LONGEST_CODE.map((c) => `WHEN geo_n.p LIKE ${literal(`+${c.phone}%`)} THEN ${literal(c.code)}`).join(" ")} END ` +
  `FROM (SELECT regexp_replace(regexp_replace(btrim(${number}), '^00', '+'), '[^0-9+]', '', 'g') AS p) geo_n)`;

const companyText = (id: string) => `(SELECT ${fromText("geo_co.location")} FROM companies geo_co WHERE geo_co.id = ${id})`;
const companyPhone = (id: string) => `(SELECT ${fromPhone("geo_co.phone")} FROM companies geo_co WHERE geo_co.id = ${id})`;

/** `alias` is a contacts row. */
const personOf = (alias: string) =>
  `COALESCE(${fromText(`${alias}.location`)}, ${companyText(`${alias}.company_id`)}, ${fromPhone(`${alias}.normalized_phone`)}, ${companyPhone(`${alias}.company_id`)})`;
const person = (id: string) => `(SELECT ${personOf("geo_ct")} FROM contacts geo_ct WHERE geo_ct.id = ${id})`;
const company = (alias: string) =>
  `COALESCE(${fromText(`${alias}.location`)}, ${fromPhone(`${alias}.phone`)}, ` +
  `(SELECT geo_l.k FROM (SELECT ${fromText("geo_ld.location")} AS k, geo_ld.created_at FROM leads geo_ld WHERE geo_ld.company_id = ${alias}.id) geo_l ` +
  `WHERE geo_l.k IS NOT NULL ORDER BY geo_l.created_at DESC LIMIT 1))`;
const deal = (alias: string) =>
  `COALESCE(${fromText(`${alias}.location`)}, ${companyText(`${alias}.company_id`)}, ${person(`${alias}.contact_id`)})`;

const lead = (alias: string) => `COALESCE(${fromText(`${alias}.location`)}, ${person(`${alias}.contact_id`)}, ${companyText(`${alias}.company_id`)})`;

/** A task has no country, and partners keep a free-text region only. */
type GeoObject = Exclude<ObjectKey, "task" | "partner" | "partner_lead">;

/** SQL over its own table, unaliased, as the report engine queries it. */
const COUNTRY_SQL: Record<GeoObject, string> = {
  lead: lead('"leads"'),
  contact: personOf('"contacts"'),
  company: company('"companies"'),
  deal: deal('"deals"'),
  // As `touchCountry` places one, so a dials widget and the Overview agree.
  call: `COALESCE(${person('"calls".contact_id')}, ${fromPhone('"calls".external_number')}, (SELECT ${deal("geo_dl")} FROM deals geo_dl WHERE geo_dl.id = "calls".deal_id))`,
  activity:
    `COALESCE(${person('"activities".contact_id')}, (SELECT ${deal("geo_dl")} FROM deals geo_dl WHERE geo_dl.id = "activities".deal_id), ` +
    `CASE WHEN "activities".subject_type = 'company' THEN (SELECT ${company("geo_cm")} FROM companies geo_cm WHERE geo_cm.id = "activities".subject_id) END)`,
  // A meeting is its lead's, else its person's.
  meeting: `COALESCE((SELECT ${lead("geo_ml")} FROM leads geo_ml WHERE geo_ml.id = "meetings".lead_id), ${person('"meetings".contact_id')})`,
  // As `touchCountry` places one.
  touch: `COALESCE(${person('"touches".contact_id')}, ${fromPhone('"touches".number')}, (SELECT ${deal("geo_dl")} FROM deals geo_dl WHERE geo_dl.id = "touches".deal_id))`,
};

/**
 * For the readers that are not the report engine, so both say the same country. Over a table under
 * `alias`.
 */
export function countryOf(object: "lead" | "contact" | "deal", alias: string): SQL {
  const own = object === "lead" ? lead(alias) : object === "contact" ? personOf(alias) : deal(alias);
  return sql.raw(`COALESCE(${own}, ${literal(UNKNOWN)})`);
}

/**
 * Its person's, else the number dialled (a call to nobody known), else the opportunity it is filed on, as
 * Reports places a call or an activity.
 */
export function touchCountry(contactId: string, number: string, dealId: string): SQL {
  return sql.raw(
    `COALESCE(${person(contactId)}, ${fromPhone(number)}, (SELECT ${deal("geo_dl")} FROM deals geo_dl WHERE geo_dl.id = ${dealId}), ${literal(UNKNOWN)})`,
  );
}

/** A code mapped through a fixed table, the code itself evaluated once. */
const mapped = (country: string, to: (code: string) => string) =>
  `(CASE ${country} ${COUNTRIES.map((c) => `WHEN ${literal(c.code)} THEN ${literal(to(c.code))}`).join(" ")} ELSE ${literal(UNKNOWN)} END)`;

const byCode = new Map(COUNTRIES.map((c) => [c.code, c]));

const COUNTRY_NOTE =
  "Its own location read as a country, else its company's, else a phone number's country code " +
  "(a call: its person's, else the number dialled). Unknown when none of them says.";

export function geoFields(object: GeoObject): BuiltinField[] {
  const country = `COALESCE(${COUNTRY_SQL[object]}, ${literal(UNKNOWN)})`;
  return [
    {
      key: "country",
      label: "Country",
      type: "select",
      column: sql.raw(country) as SQL,
      closed: COUNTRY_KEYS,
      labels: COUNTRY_NAMES,
      report: { group: true, filter: true },
      note: `${COUNTRY_NOTE} Filter by ISO code (GB, ZA, US…) or unknown.`,
    },
    {
      key: "worldRegion",
      label: "World region",
      type: "select",
      column: sql.raw(mapped(COUNTRY_SQL[object], (code) => byCode.get(code)!.region)),
      closed: REGION_KEYS,
      labels: REGION_NAMES,
      report: { group: true, filter: true },
      note: "Its country's part of the world: UK and Ireland, Europe, Middle East, North America, Latin America, APAC or Africa.",
    },
    {
      key: "timeZone",
      label: "Time zone",
      type: "select",
      column: sql.raw(mapped(COUNTRY_SQL[object], (code) => byCode.get(code)!.timeZone)),
      closed: TIME_ZONE_KEYS,
      labels: TIME_ZONE_NAMES,
      report: { group: true, filter: true },
      note: "Its country's main time zone (one per country: the United States reads as New York).",
    },
  ];
}
