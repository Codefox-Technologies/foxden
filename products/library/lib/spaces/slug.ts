import { randomInt } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { spaceSlugAliases, spaces } from "@/lib/db/schema";
import { saysWords, slugify } from "./slugify";

export { saysWords, slugify };

/**
 * The suite's link prefixes, now and to come (phase 4, `[[fennec:deal/dl_…]]`): no new space takes one, so a link
 * into another product never reads as a link into a space. 0039's trigger refuses one written by hand; a space that
 * held one before it keeps it.
 */
export const RESERVED_SLUGS = ["fennec", "arctic", "corsac", "pampas", "culpeo", "cape", "sechura", "pulse"] as const;

export const isReservedSlug = (slug: string): boolean => (RESERVED_SLUGS as readonly string[]).includes(slug);

/** The letters and digits a tail is drawn from: lowercase, and none that reads as another (no 0 or o, no 1, l or i). */
export const TAIL_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
export const TAIL_LENGTH = 4;
/** A random tail: four of `TAIL_ALPHABET`, about 920,000 of them. It is not a secret; it only keeps addresses apart. */
export const randomTail = (): string => Array.from({ length: TAIL_LENGTH }, () => TAIL_ALPHABET[randomInt(TAIL_ALPHABET.length)]).join("");

/** Whether any space in the organisation has this address now, or had it before its managers changed it (0094). */
async function inUse(db: DbOrTx, organisationId: string, slug: string): Promise<boolean> {
  const [now] = await db.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, organisationId), eq(spaces.slug, slug))).limit(1);
  return !!now || (await spaceOfOldSlug(db, organisationId, slug)) !== null;
}

/**
 * `base`, or `base` with a random tail when the organisation already has it or it is reserved: for a slug an operator's
 * run brings with it (an import, whose source's links name it), a person's own space made at sign-in and a product's
 * filing space. Never for a space a member makes or re-addresses: that is `tailedSlug`.
 */
export async function uniqueSlug(db: DbOrTx, organisationId: string, base: string): Promise<string> {
  return isReservedSlug(base) || (await inUse(db, organisationId, base)) ? tailedSlug(db, organisationId, base) : base;
}

/**
 * A space's address as a member's act gives it one (New space, a manager changing its address): `base` with a random
 * tail, always. A slug that came back clean unless the name was taken would tell its maker whether the organisation
 * holds a space by that name, private or not (§7.5; the security review); this one says nothing either
 * way. Should a tail land on an address in use, another is drawn, so the answer has the same shape whatever else
 * exists: nothing here refuses, and nothing here is clean, because of another space. `tail` is for a test to steer.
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

/**
 * The space each of these addresses names in the organisation, by the address it has now or one it had (0094): what a
 * link written as `[[address:Page]]` resolves by. An address nothing has or had is absent.
 */
export async function spaceIdsBySlug(db: DbOrTx, organisationId: string, slugs: readonly string[]): Promise<Map<string, string>> {
  if (!slugs.length) return new Map();
  const old = await db.select({ slug: spaceSlugAliases.slug, id: spaceSlugAliases.spaceId }).from(spaceSlugAliases).where(and(eq(spaceSlugAliases.organisationId, organisationId), inArray(spaceSlugAliases.slug, [...slugs])));
  const now = await db.select({ slug: spaces.slug, id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, organisationId), inArray(spaces.slug, [...slugs])));
  return new Map([...old, ...now].map((r) => [r.slug, r.id]));
}
