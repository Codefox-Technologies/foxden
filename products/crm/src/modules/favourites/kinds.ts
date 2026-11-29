/**
 * What a favourite is, from its id's prefix (Corwin). Pure, so the
 * record page's star and the sidebar can import it without the database.
 */
export const FAVOURITE_KINDS = {
  lead: { prefix: "lead_", path: "/leads/" },
  contact: { prefix: "cnt_", path: "/contacts/" },
  company: { prefix: "cmp_", path: "/companies/" },
  deal: { prefix: "dl_", path: "/deals/" },
  partner: { prefix: "prt_", path: "/partners/" },
} as const;

export type FavouriteKind = keyof typeof FAVOURITE_KINDS;

export interface Favourite {
  recordId: string;
  kind: FavouriteKind;
  name: string;
  /** The record's page. */
  href: string;
}

export function favouriteKind(recordId: string): FavouriteKind | null {
  for (const [kind, { prefix }] of Object.entries(FAVOURITE_KINDS)) if (recordId.startsWith(prefix)) return kind as FavouriteKind;
  return null;
}

export const favouriteHref = (kind: FavouriteKind, recordId: string) => `${FAVOURITE_KINDS[kind].path}${recordId}`;
