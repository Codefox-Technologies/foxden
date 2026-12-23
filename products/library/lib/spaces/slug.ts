import { randomInt } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { spaceSlugAliases, spaces } from "@/lib/db/schema";
import { saysWords, slugify } from "./slugify";

export { saysWords, slugify };

/**
 * No new space takes a suite link prefix, so a link into another product never reads as a link into a
 * space.
 */
const RESERVED_SLUGS = ["fennec", "arctic", "corsac", "pampas", "culpeo", "cape", "sechura", "pulse"] as const;

const isReservedSlug = (slug: string): boolean => (RESERVED_SLUGS as readonly string[]).includes(slug);

/** The letters and digits a tail is drawn from: lowercase, and none that reads as another (no 0 or o, no 1, l or i). */
export const TAIL_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const TAIL_LENGTH = 4;
/** A random tail: four of `TAIL_ALPHABET`, about 920,000 of them. It is not a secret; it only keeps addresses apart. */
export const randomTail = (): string => Array.from({ length: TAIL_LENGTH }, () => TAIL_ALPHABET[randomInt(TAIL_ALPHABET.length)]).join("");

/** Whether any space in the organisation has this address now, or had it before its managers changed it (0094). */
async function inUse(db: DbOrTx, organisationId: string, slug: string): Promise<boolean> {
  const [now] = await db.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, organisationId), eq(spaces.slug, slug))).limit(1);
  return !!now || (await spaceOfOldSlug(db, organisationId, slug)) !== null;
}

/**
 * Never for a space a member makes or re-addresses, which would tell them whether the name is taken: that
 * is `tailedSlug`.
 */
export async function uniqueSlug(db: DbOrTx, organisationId: string, base: string): Promise<string> {
  return isReservedSlug(base) || (await inUse(db, organisationId, base)) ? tailedSlug(db, organisationId, base) : base;
}

/**
 * A random tail, always: a slug that came back clean unless the name was taken would tell its maker
 * whether a space by that name exists, private or not. So nothing here refuses or comes back clean because
 * of another space.
 */
export async function tailedSlug(db: DbOrTx, organisationId: string, base: string, tail: () => string = randomTail): Promise<string> {
  for (;;) {
    const slug = `${base}-${tail()}`;
    if (!(await inUse(db, organisationId, slug))) return slug;
  }
}

/** The space an address used to open (0094), when its managers have changed it since; null for none. The caller decides who may read it. */
export async function spaceOfOldSlug(db: DbOrTx, organisationId: string, slug: string): Promise<string | null> {
  const [row] = await db.select({ spaceId: spaceSlugAliases.spaceId }).from(spaceSlugAliases).where(and(eq(spaceSlugAliases.organisationId, organisationId), eq(spaceSlugAliases.slug, slug))).limit(1);
  return row?.spaceId ?? null;
}

/** An address nothing has or had is absent. */
export async function spaceIdsBySlug(db: DbOrTx, organisationId: string, slugs: readonly string[]): Promise<Map<string, string>> {
  if (!slugs.length) return new Map();
  const old = await db.select({ slug: spaceSlugAliases.slug, id: spaceSlugAliases.spaceId }).from(spaceSlugAliases).where(and(eq(spaceSlugAliases.organisationId, organisationId), inArray(spaceSlugAliases.slug, [...slugs])));
  const now = await db.select({ slug: spaces.slug, id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, organisationId), inArray(spaces.slug, [...slugs])));
  return new Map([...old, ...now].map((r) => [r.slug, r.id]));
}
