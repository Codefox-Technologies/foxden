import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { countryOf } from "@/modules/data-model/geo";
import { leadSourceKey } from "@/modules/leads/repository";

/** One rep, or a few together. Nobody named is the team. */
export type Owners = string | readonly string[];

export function ownerList(owner: Owners | null | undefined): string[] {
  return owner == null ? [] : typeof owner === "string" ? [owner] : [...owner];
}

/** TRUE for the team. */
export function ownedBy(column: SQLWrapper, owner: Owners | null | undefined): SQL {
  const ids = ownerList(owner);
  if (ids.length === 0) return sql`TRUE`;
  return ids.length === 1 ? sql`${column} = ${ids[0]}` : sql`${column} IN ${ids}`;
}

/** Each compared as its key (`leadSourceKey`); TRUE for none. */
export function sourcedFrom(column: SQLWrapper, sources: string | readonly string[] | null | undefined): SQL {
  const list = ownerList(sources);
  if (list.length === 0) return sql`TRUE`;
  return sql`${leadSourceKey(column)} IN (${sql.join(list.map((s) => leadSourceKey(s)), sql`, `)})`;
}

/** ISO codes, or unknown; TRUE for none. */
export function inCountries(country: () => SQL, countries: readonly string[] | null | undefined): SQL {
  return countries?.length ? sql`${country()} IN ${countries}` : sql`TRUE`;
}

/** By Reports' rule (`countryOf`); TRUE for none. */
export function leadInCountries(alias: string, countries: readonly string[] | null | undefined): SQL {
  return inCountries(() => countryOf("lead", alias), countries);
}
