import { createHash, randomInt } from "node:crypto";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { env } from "@/lib/config/env";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { clientIp } from "@/lib/auth/request-guard";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { pageDomains, pages, shortLinkClicks, shortLinks, users } from "@/lib/db/schema";
import type { PageDomainServes, PageDomainState, ShortLinkState } from "@/lib/db/schema/pages";
import { stable } from "@/lib/campaigns/fingerprint";
import { isSafeHref } from "@/lib/design/document";
import { cleanTag } from "@/lib/audience/contacts";
import { newId } from "@/lib/ids";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import type { Via } from "@/lib/outward/hold";
import { publishRight } from "./hold";
import { pageAddress } from "./pages";
import type { ResultDays } from "./results";
import { countParts, deviceOf, fromOf } from "./link-parts";
import { lockedToday, noPassword, passwordColumns } from "./link-password";
import { countable, utcDay, visitorMayCount } from "./visits";
import { HEAD } from "@/lib/brand/head";
import { DOMAIN_COPY, DOMAIN_STATE_COPY, LINK_REFUSE } from "./words";

/**
 * One code space for every address: `domain_id` decides only how the link reads, never where the code answers. Going
 * live is publishing: a tool's link waits for a person while the hold is on. Where a live link goes, its code and its
 * address never change: turn it off, change it, turn it on. Stopping is never held: an end set or brought nearer, or
 * a password set, applies to a live link at once; an end moved later or taken away, and taking the password away,
 * wait until it is off.
 */

export const LINK_LIMITS = { name: 120, destination: 2000, tag: 60, note: 500, reason: 300, redirect: { max: 300, windowMs: 60_000 }, count: { max: 60, windowMs: 60_000 } } as const;
/** A link's code: 3 to 40 lower-case letters, digits and hyphens. */
const CODE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

export type ShortLinkRow = typeof shortLinks.$inferSelect;

/**
 * Taken again under the link's lock and refused when they differ (or when none came), so a destination changed after
 * the person looked never goes live on their click.
 */
export function linkFingerprint(
  link: Pick<ShortLinkRow, "pageId" | "destination" | "code" | "domainId" | "utmSource" | "utmMedium" | "utmCampaign" | "askedAt" | "endsAt" | "afterEndPageId" | "afterEndDestination" | "passwordSetAt"> & { noCountries?: boolean },
): string {
  return createHash("sha256")
    .update(
      stable({
        page: link.pageId,
        to: link.destination,
        code: link.code,
        domain: link.domainId,
        tags: [link.utmSource, link.utmMedium, link.utmCampaign],
        asked: link.askedAt?.toISOString() ?? null,
        ends: link.endsAt?.toISOString() ?? null,
        after: [link.afterEndPageId, link.afterEndDestination],
        password: link.passwordSetAt?.toISOString() ?? null,
        // Named only when countries are not looked up, so a link that never said no keeps the fingerprint it had.
        ...(link.noCountries ? { no_countries: true } : {}),
      }),
    )
    .digest("base64url")
    .slice(0, 22);
}

export const madeCode = (): string => Array.from({ length: 6 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");

const tag = (raw: unknown): string | null => {
  const s = typeof raw === "string" ? raw.trim() : "";
  return s ? s.slice(0, LINK_LIMITS.tag) : null;
};

/** Never over a parameter it already has. */
export function withTags(address: string, tags: { source: string | null; medium: string | null; campaign: string | null }): string {
  const url = new URL(address);
  for (const [name, value] of [["utm_source", tags.source], ["utm_medium", tags.medium], ["utm_campaign", tags.campaign]] as const) {
    if (value && !url.searchParams.has(name)) url.searchParams.set(name, value);
  }
  return url.toString();
}

interface LinkInput {
  name?: unknown;
  code?: unknown;
  /** The address it is shown on: a domain_id, or null or "" for Growth's own; left out, the default (a new link) or unchanged. */
  domainId?: unknown;
  /** When it ends (an ISO time or a Date), or null or "" for never; left out, unchanged. */
  endsAt?: unknown;
  /** Where people go once it has ended: a page, or an https address, or neither ("" both). Left out, unchanged. */
  afterEndPageId?: unknown;
  afterEndDestination?: unknown;
  /** Written, never read back. */
  password?: unknown;
  removePassword?: unknown;
  tags?: unknown;
  pageId?: unknown;
  destination?: unknown;
  utmSource?: unknown;
  utmMedium?: unknown;
  utmCampaign?: unknown;
  /**
   * On applies at once; off again (more collected) waits until the link is off, and so reaches a person when it is
   * turned on.
   */
  noCountries?: unknown;
}

async function readWhere(dbx: DbOrTx, input: LinkInput): Promise<Refused | { pageId: string | null; destination: string | null }> {
  const page = typeof input.pageId === "string" && input.pageId.trim() ? input.pageId.trim() : null;
  const address = typeof input.destination === "string" && input.destination.trim() ? input.destination.trim() : null;
  if (page && address) return { error: LINK_REFUSE.both };
  if (!page && !address) return { error: LINK_REFUSE.where };
  if (address) {
    if (address.length > LINK_LIMITS.destination || !/^https:\/\//i.test(address) || !isSafeHref(address)) return { error: LINK_REFUSE.notHttps(address.slice(0, 80)) };
    return { pageId: null, destination: address };
  }
  const [row] = await dbx.select({ id: pages.id, archivedAt: pages.archivedAt }).from(pages).where(eq(pages.id, page!)).limit(1);
  if (!row) return { error: LINK_REFUSE.noPage(page!) };
  if (row.archivedAt) return { error: LINK_REFUSE.archivedPage };
  return { pageId: row.id, destination: null };
}

export interface LinkDomain {
  id: string;
  host: string;
  serves: PageDomainServes;
  state: PageDomainState;
  removed: boolean;
}

/** It answers on every address, whatever the link is shown on. */
export const ownShortAddress = (code: string): string => `${env().BASE_URL.replace(/\/+$/, "")}/go/${code}`;

/** A removed address is never shown: Growth's own stands in. */
export function shortAddressOf(code: string, domain: Pick<LinkDomain, "host" | "serves" | "removed"> | null): string {
  if (!domain || domain.removed) return ownShortAddress(code);
  return domain.serves === "links" ? `https://${domain.host}/${code}` : `https://${domain.host}/go/${code}`;
}

async function defaultLinkDomain(dbx: DbOrTx): Promise<string | null> {
  const [row] = await dbx
    .select({ id: pageDomains.id })
    .from(pageDomains)
    .where(and(eq(pageDomains.serves, "links"), eq(pageDomains.state, "ready"), isNull(pageDomains.removedAt)))
    .orderBy(desc(pageDomains.createdAt), desc(pageDomains.id))
    .limit(1);
  return row?.id ?? null;
}

export async function linkAddressChoices(dbx: DbOrTx): Promise<{ addresses: Array<{ id: string; label: string; prefix: string }>; defaultId: string }> {
  const own = new URL(env().BASE_URL).host;
  const rows = await dbx
    .select({ id: pageDomains.id, host: pageDomains.host, serves: pageDomains.serves, state: pageDomains.state })
    .from(pageDomains)
    .where(isNull(pageDomains.removedAt))
    .orderBy(desc(pageDomains.createdAt), desc(pageDomains.id));
  return {
    addresses: [
      { id: "", label: `${own} (${HEAD.place}'s own)`, prefix: `${own}/go/` },
      ...rows.map((d) => ({ id: d.id, label: `${d.host} (${DOMAIN_COPY.servesChip[d.serves]}, ${DOMAIN_STATE_COPY[d.state].label.toLowerCase()})`, prefix: d.serves === "links" ? `${d.host}/` : `${d.host}/go/` })),
    ],
    defaultId: (await defaultLinkDomain(dbx)) ?? "",
  };
}

async function readDomain(dbx: DbOrTx, raw: unknown): Promise<Refused | { domainId: string | null }> {
  const id = typeof raw === "string" ? raw.trim() : raw === null ? "" : String(raw ?? "");
  if (!id) return { domainId: null };
  const [d] = await dbx.select({ id: pageDomains.id, host: pageDomains.host, removedAt: pageDomains.removedAt }).from(pageDomains).where(eq(pageDomains.id, id)).limit(1);
  if (!d) return { error: LINK_REFUSE.noDomain(id) };
  if (d.removedAt) return { error: LINK_REFUSE.domainRemoved(d.host) };
  return { domainId: d.id };
}

async function addressGone(dbx: DbOrTx, domainId: string | null): Promise<boolean> {
  if (!domainId) return false;
  const [d] = await dbx.select({ removedAt: pageDomains.removedAt }).from(pageDomains).where(eq(pageDomains.id, domainId)).limit(1);
  return !d || d.removedAt !== null;
}

export const LINK_TAG_LIMITS = { tags: 10, tag: 40 } as const;

/** Tags as kept: each one line with no comma, at most 40 characters; at most ten; sorted and unique. */
function cleanLinkTags(raw: readonly unknown[]): Refused | { tags: string[] } {
  const tags = [...new Set(raw.filter((t): t is string => typeof t === "string").map(cleanTag).filter(Boolean))].sort();
  if (tags.some((t) => t.length > LINK_TAG_LIMITS.tag)) return { error: LINK_REFUSE.tagLong(LINK_TAG_LIMITS.tag) };
  if (tags.length > LINK_TAG_LIMITS.tags) return { error: LINK_REFUSE.tagsMany(LINK_TAG_LIMITS.tags) };
  return { tags };
}

export const isLiveNow = (link: Pick<ShortLinkRow, "state" | "endsAt">, now: Date = new Date()): boolean => link.state === "live" && !(link.endsAt && link.endsAt.getTime() <= now.getTime());
const hasEnded = (link: Pick<ShortLinkRow, "endsAt">, now: Date = new Date()): boolean => Boolean(link.endsAt && link.endsAt.getTime() <= now.getTime());

export const LINK_END_LIMITS = { soonestMs: 60_000, latestMs: 5 * 366 * 86_400_000 } as const;

/** An end as given: a time at least a minute and at most five years ahead, or null for never. */
function readEnd(raw: unknown, now: Date): Refused | { endsAt: Date | null } {
  if (raw === null || raw === "") return { endsAt: null };
  const at = raw instanceof Date ? raw : typeof raw === "string" ? new Date(raw) : new Date(NaN);
  if (Number.isNaN(at.getTime())) return { error: LINK_REFUSE.endBad };
  if (at.getTime() < now.getTime() + LINK_END_LIMITS.soonestMs) return { error: LINK_REFUSE.endSoon };
  if (at.getTime() > now.getTime() + LINK_END_LIMITS.latestMs) return { error: LINK_REFUSE.endFar };
  return { endsAt: at };
}

async function readAfterEnd(dbx: DbOrTx, input: LinkInput): Promise<Refused | { afterEndPageId: string | null; afterEndDestination: string | null }> {
  const page = typeof input.afterEndPageId === "string" ? input.afterEndPageId.trim() : "";
  const address = typeof input.afterEndDestination === "string" ? input.afterEndDestination.trim() : "";
  if (!page && !address) return { afterEndPageId: null, afterEndDestination: null };
  const read = await readWhere(dbx, { pageId: page || undefined, destination: address || undefined });
  if ("error" in read) return read;
  return { afterEndPageId: read.pageId, afterEndDestination: read.destination };
}

const cleanName = (raw: unknown): Refused | string => {
  const name = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
  if (!name) return { error: LINK_REFUSE.noName };
  return name.slice(0, LINK_LIMITS.name);
};

const nameOf = async (dbx: DbOrTx, id: string) => (await dbx.select({ name: users.name }).from(users).where(eq(users.id, id)).limit(1))[0]?.name ?? "Someone";

/** Make a link: live, or, for a tool while the hold is on, waiting for a person (with the note). */
export async function createShortLink(db: Db, by: User, input: LinkInput & { note?: unknown }, via: Via): Promise<Refused | ShortLinkRow> {
  try {
    return await db.transaction(async (tx) => {
      const right = await publishRight(tx, by, via);
      return createShortLinkIn(tx, by, input, right === "publish" ? "live" : "ask");
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: LINK_REFUSE.taken(typeof input.code === "string" ? input.code.trim().toLowerCase() : "") };
    throw err;
  }
}

/**
 * In the caller's transaction. `quiet` leaves out its own activity entry (an import writes one for all). A code taken
 * throws the unique violation.
 */
async function createShortLinkIn(tx: DbOrTx, by: User, input: LinkInput & { note?: unknown }, mode: "live" | "ask" | "off", opts: { quiet?: boolean } = {}): Promise<Refused | ShortLinkRow> {
  const name = cleanName(input.name);
  if (typeof name !== "string") return name;
  const given = typeof input.code === "string" && input.code.trim() ? input.code.trim().toLowerCase() : null;
  if (given !== null && !CODE.test(given)) return { error: LINK_REFUSE.code };
  const note = typeof input.note === "string" && input.note.trim() ? input.note.trim().slice(0, LINK_LIMITS.note) : null;
  const where = await readWhere(tx, input);
  if ("error" in where) return where;
  const shown = input.domainId === undefined ? { domainId: await defaultLinkDomain(tx) } : await readDomain(tx, input.domainId);
  if ("error" in shown) return shown;
  const tags = cleanLinkTags(Array.isArray(input.tags) ? input.tags : []);
  if ("error" in tags) return tags;
  const code = given ?? madeCode();
  const now = new Date();
  const end = input.endsAt === undefined ? { endsAt: null } : readEnd(input.endsAt, now);
  if ("error" in end) return end;
  const after = await readAfterEnd(tx, input);
  if ("error" in after) return after;
  if (!end.endsAt && (after.afterEndPageId || after.afterEndDestination)) return { error: LINK_REFUSE.afterNeedsEnd };
  const pw = input.password === undefined || input.password === "" ? null : await passwordColumns(input.password, { code, name }, by, now);
  if (pw && "error" in pw) return pw;
  const [row] = await tx
    .insert(shortLinks)
    .values({
      id: newId("shl"),
      code,
      name,
      ...where,
      domainId: shown.domainId,
      tags: tags.tags,
      endsAt: end.endsAt,
      ...after,
      ...(pw ?? {}),
      utmSource: tag(input.utmSource) ?? (where.pageId ? code : null),
      utmMedium: tag(input.utmMedium),
      utmCampaign: tag(input.utmCampaign),
      state: mode === "live" ? "live" : mode === "ask" ? "waiting" : "off",
      ...(mode === "live" ? { turnedOnAt: now, turnedOnBy: by.id } : mode === "ask" ? { askedBy: by.id, askedAt: now, askNote: note } : {}),
      createdBy: by.id,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (!opts.quiet) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: mode === "ask" ? "short_link.asked" : "short_link.created", targetType: "short_link", targetId: row!.id, meta: { state: row!.state } });
  if (pw) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "short_link.password_set", targetType: "short_link", targetId: row!.id });
  if (mode === "ask") await tellManagers(tx, { topic: "asks", tone: "warning", title: `${await nameOf(tx, by.id)} asks to turn on the short link ${name}`, body: "It waits for you: turn it on, or send it back with a reason.", href: `/links/${row!.id}`, groupKey: `short_link:${row!.id}` });
  if (mode === "live") forgetLinks();
  return row!;
}

/** A change to what a person approves sends an ask back. */
export async function updateShortLink(db: Db, by: User, id: string, input: LinkInput): Promise<Refused | ShortLinkRow> {
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx.select().from(shortLinks).where(eq(shortLinks.id, id)).for("update").limit(1);
      if (!row) return { error: LINK_REFUSE.notFound(id) };
      const set: Partial<typeof shortLinks.$inferInsert> = {};
      if (input.name !== undefined) {
        const name = cleanName(input.name);
        if (typeof name !== "string") return name;
        if (name !== row.name) set.name = name;
      }
      const where = input.pageId !== undefined || input.destination !== undefined;
      const moves = where || input.code !== undefined || input.domainId !== undefined || input.utmSource !== undefined || input.utmMedium !== undefined || input.utmCampaign !== undefined;
      if (moves) {
        if (where) {
          const read = await readWhere(tx, input);
          if ("error" in read) return read;
          if (read.pageId !== row.pageId || read.destination !== row.destination) Object.assign(set, read);
        }
        if (input.code !== undefined) {
          const code = typeof input.code === "string" ? input.code.trim().toLowerCase() : "";
          if (!CODE.test(code)) return { error: LINK_REFUSE.code };
          if (code !== row.code) set.code = code;
        }
        if (input.domainId !== undefined) {
          const shown = await readDomain(tx, input.domainId);
          if ("error" in shown) return shown;
          if (shown.domainId !== row.domainId) set.domainId = shown.domainId;
        }
        for (const [key, value] of [["utmSource", input.utmSource], ["utmMedium", input.utmMedium], ["utmCampaign", input.utmCampaign]] as const) {
          if (value !== undefined && tag(value) !== row[key]) set[key] = tag(value);
        }
        const changed = ["pageId", "destination", "code", "domainId", "utmSource", "utmMedium", "utmCampaign"].some((k) => k in set);
        if (changed && row.state === "live") return { error: LINK_REFUSE.live };
      }
      const now = new Date();
      const notes: Array<"ends_changed" | "password_set" | "password_removed" | "tags_changed"> = [];
      // The same end given again (a form posting what it showed) is no change, even once it has passed.
      const sameEnd = input.endsAt !== undefined && input.endsAt !== null && input.endsAt !== "" && row.endsAt !== null && new Date(input.endsAt as string).getTime() === row.endsAt.getTime();
      if (input.endsAt !== undefined && !sameEnd) {
        const end = readEnd(input.endsAt, now);
        if ("error" in end) return end;
        if ((end.endsAt?.getTime() ?? null) !== (row.endsAt?.getTime() ?? null)) {
          // Sooner is never held; later or never waits until the link is off.
          const sooner = end.endsAt !== null && (row.endsAt === null || end.endsAt.getTime() < row.endsAt.getTime());
          if (row.state === "live" && !sooner) return { error: LINK_REFUSE.endLater };
          set.endsAt = end.endsAt;
          notes.push("ends_changed");
        }
      }
      if (input.afterEndPageId !== undefined || input.afterEndDestination !== undefined) {
        const after = await readAfterEnd(tx, input);
        if ("error" in after) return after;
        if (after.afterEndPageId !== row.afterEndPageId || after.afterEndDestination !== row.afterEndDestination) {
          if (row.state === "live") return { error: LINK_REFUSE.endLater };
          Object.assign(set, after);
          if (!notes.includes("ends_changed")) notes.push("ends_changed");
        }
      }
      const endsAt = "endsAt" in set ? set.endsAt : row.endsAt;
      const afterSet = ("afterEndPageId" in set ? set.afterEndPageId : row.afterEndPageId) || ("afterEndDestination" in set ? set.afterEndDestination : row.afterEndDestination);
      if (!endsAt && afterSet) {
        // Taking the end away takes where it sent after with it.
        if (input.endsAt !== undefined && (input.afterEndPageId === undefined && input.afterEndDestination === undefined)) Object.assign(set, { afterEndPageId: null, afterEndDestination: null });
        else return { error: LINK_REFUSE.afterNeedsEnd };
      }
      if (input.removePassword === true) {
        if (row.passwordHash) {
          if (row.state === "live") return { error: LINK_REFUSE.passwordAway };
          Object.assign(set, noPassword);
          notes.push("password_removed");
        }
      } else if (input.password !== undefined && input.password !== "") {
        const pw = await passwordColumns(input.password, { code: (set.code as string | undefined) ?? row.code, name: (set.name as string | undefined) ?? row.name }, by, now);
        if ("error" in pw) return pw;
        Object.assign(set, pw);
        notes.push("password_set");
      }
      if (input.tags !== undefined) {
        const tags = cleanLinkTags(Array.isArray(input.tags) ? input.tags : []);
        if ("error" in tags) return tags;
        if (tags.tags.join("\n") !== row.tags.join("\n")) {
          set.tags = tags.tags;
          notes.push("tags_changed");
        }
      }
      if (input.noCountries !== undefined) {
        const no = typeof input.noCountries === "boolean" ? input.noCountries : input.noCountries === "true" || input.noCountries === "on" ? true : input.noCountries === "false" || input.noCountries === "off" ? false : null;
        if (no === null) return { error: LINK_REFUSE.countriesFlag };
        if (no !== row.noCountries) {
          // Not looking them up applies at once; looking them up again collects more, so it waits until the link is off.
          if (!no && row.state === "live") return { error: LINK_REFUSE.countriesLive };
          set.noCountries = no;
        }
      }
      const approved = ["pageId", "destination", "code", "domainId", "utmSource", "utmMedium", "utmCampaign", "endsAt", "afterEndPageId", "afterEndDestination", "passwordSetAt"].some((k) => k in set) || set.noCountries === false;
      // What a person was asked to turn on is not what it is now: the ask goes back.
      if (approved && row.state === "waiting") Object.assign(set, { state: "off" as const, askedAt: null, askedBy: null, askNote: null });
      if (Object.keys(set).length === 0) return row;
      const [saved] = await tx.update(shortLinks).set({ ...set, updatedAt: now }).where(eq(shortLinks.id, id)).returning();
      // The password's own columns are never named in the activity log, only that it was set or taken away.
      const fields = Object.keys(set).filter((k) => !k.startsWith("password") && k !== "tags");
      if (fields.length) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "short_link.updated", targetType: "short_link", targetId: id, meta: { fields: fields.join(",") } });
      for (const n of notes) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: `short_link.${n}`, targetType: "short_link", targetId: id });
      if (row.state === "live") forgetLinks();
      return saved!;
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: LINK_REFUSE.taken(typeof input.code === "string" ? input.code.trim().toLowerCase() : "") };
    throw err;
  }
}

/** On a screen it always carries what the person saw (`linkFingerprint`). */
export async function turnOnShortLink(db: Db, by: User, id: string, via: Via, note?: unknown, opts: { fingerprint?: unknown } = {}): Promise<Refused | ShortLinkRow> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(shortLinks).where(eq(shortLinks.id, id)).for("update").limit(1);
    if (!row) return { error: LINK_REFUSE.notFound(id) };
    if (row.state === "live") return { error: LINK_REFUSE.liveAlready };
    if (row.state === "waiting") return { error: LINK_REFUSE.waits };
    if (via === "screen" && opts.fingerprint !== linkFingerprint(row)) return { error: LINK_REFUSE.changed };
    if (await addressGone(tx, row.domainId)) return { error: LINK_REFUSE.addressRemoved };
    if (hasEnded(row)) return { error: LINK_REFUSE.ended };
    const where = await readWhere(tx, { pageId: row.pageId ?? undefined, destination: row.destination ?? undefined });
    if ("error" in where) return where;
    const now = new Date();
    if ((await publishRight(tx, by, via)) === "ask") {
      const [saved] = await tx
        .update(shortLinks)
        .set({ state: "waiting", askedBy: by.id, askedAt: now, askNote: typeof note === "string" && note.trim() ? note.trim().slice(0, LINK_LIMITS.note) : null, sentBackNote: null, updatedAt: now })
        .where(eq(shortLinks.id, id))
        .returning();
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "short_link.asked", targetType: "short_link", targetId: id });
      await tellManagers(tx, { topic: "asks", tone: "warning", title: `${await nameOf(tx, by.id)} asks to turn on the short link ${row.name}`, body: "It waits for you: turn it on, or send it back with a reason.", href: `/links/${id}`, groupKey: `short_link:${id}` });
      return saved!;
    }
    const [saved] = await tx.update(shortLinks).set({ state: "live", turnedOnAt: now, turnedOnBy: by.id, sentBackNote: null, updatedAt: now }).where(eq(shortLinks.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "short_link.turned_on", targetType: "short_link", targetId: id, meta: { via } });
    forgetLinks();
    return saved!;
  });
}

export async function answerLinkAsk(db: Db, by: User, id: string, answer: { turnOn: true; fingerprint?: unknown } | { sendBack: unknown }): Promise<Refused | ShortLinkRow> {
  if (by.kind === "agent") return { error: LINK_REFUSE.personOnly };
  const reason = "sendBack" in answer ? (typeof answer.sendBack === "string" ? answer.sendBack.trim() : "") : null;
  if (reason !== null && !reason) return { error: LINK_REFUSE.sayWhy };
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(shortLinks).where(eq(shortLinks.id, id)).for("update").limit(1);
    if (!row) return { error: LINK_REFUSE.notFound(id) };
    if (row.state !== "waiting") return { error: LINK_REFUSE.noLongerWaiting };
    const now = new Date();
    if (reason === null) {
      // Bound to what the person saw: the destination, code and tags of this ask. Without it, or changed since, refused.
      if (!("turnOn" in answer) || answer.fingerprint !== linkFingerprint(row)) return { error: LINK_REFUSE.changed };
      if (await addressGone(tx, row.domainId)) return { error: LINK_REFUSE.addressRemoved };
      if (hasEnded(row)) return { error: LINK_REFUSE.ended };
      const where = await readWhere(tx, { pageId: row.pageId ?? undefined, destination: row.destination ?? undefined });
      if ("error" in where) return where;
      const [saved] = await tx.update(shortLinks).set({ state: "live", turnedOnAt: now, turnedOnBy: by.id, updatedAt: now }).where(eq(shortLinks.id, id)).returning();
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "short_link.turned_on", targetType: "short_link", targetId: id, meta: { asked_by: row.askedBy } });
      await tellPerson(tx, row.askedBy, { topic: "answers", tone: "success", title: `${await nameOf(tx, by.id)} turned on ${row.name}`, href: `/links/${id}`, groupKey: `short_link:${id}` }, by.id);
      forgetLinks();
      return saved!;
    }
    const [saved] = await tx
      .update(shortLinks)
      .set({ state: "off", sentBackNote: reason.slice(0, LINK_LIMITS.reason), askedAt: null, askNote: null, updatedAt: now })
      .where(eq(shortLinks.id, id))
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "short_link.sent_back", targetType: "short_link", targetId: id });
    await tellPerson(tx, row.askedBy, { topic: "answers", tone: "warning", title: `${await nameOf(tx, by.id)} sent back ${row.name}`, body: reason.slice(0, LINK_LIMITS.reason), href: `/links/${id}`, groupKey: `short_link:${id}` }, by.id);
    return saved!;
  });
}

/** Never held. A waiting ask closes with it. */
export async function turnOffShortLink(db: Db, by: User, id: string): Promise<Refused | ShortLinkRow> {
  const done = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(shortLinks).where(eq(shortLinks.id, id)).for("update").limit(1);
    if (!row) return { error: LINK_REFUSE.notFound(id) };
    if (row.state === "off") return row;
    const now = new Date();
    const [saved] = await tx.update(shortLinks).set({ state: "off", turnedOffAt: now, turnedOffBy: by.id, askedAt: null, askNote: null, updatedAt: now }).where(eq(shortLinks.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "short_link.turned_off", targetType: "short_link", targetId: id });
    return saved!;
  });
  forgetLinks();
  return done;
}

export interface ShortLinkView {
  link: ShortLinkRow;
  fingerprint: string;
  /** Where people are sent now (with the tags), or null: a page that is not live sends nobody anywhere. */
  goesTo: string | null;
  page: { id: string; name: string; live: boolean } | null;
  /** The address it is shown on (null: Growth's own), and the short address it is shown, copied and printed as. */
  domain: LinkDomain | null;
  shortAddress: string;
  /** False while its address does not point here yet: the code also answers at `ownAddress` meanwhile. */
  addressReady: boolean;
  ownAddress: string;
  /** It sends people where `afterEnd` says, or tells them it has ended. */
  ended: boolean;
  /** Null: told it has ended. */
  afterEnd: { goesTo: string | null; page: { id: string; name: string } | null };
  hasPassword: boolean;
  /** 100 wrong passwords today: its form is closed until midnight UTC. */
  passwordLockedToday: boolean;
  passwordSetByName: string | null;
  askedByName: string | null;
  askedByAgent: boolean;
}

type PageSpot = { slug: string; isHome: boolean; live: boolean; host: string | null };

function goesTo(link: ShortLinkRow, page: PageSpot | null): string | null {
  const tags = { source: link.utmSource, medium: link.utmMedium, campaign: link.utmCampaign };
  if (link.destination) return withTags(link.destination, tags);
  if (!page || !page.live) return null;
  return withTags(pageAddress(page, page.host ? { host: page.host } : null), tags);
}

/** Without its tags. */
function afterEndTo(link: ShortLinkRow, page: PageSpot | null): string | null {
  if (link.afterEndDestination) return link.afterEndDestination;
  if (!page || !page.live) return null;
  return pageAddress(page, page.host ? { host: page.host } : null);
}

async function views(dbx: DbOrTx, rows: ShortLinkRow[]): Promise<ShortLinkView[]> {
  const pageIds = rows.flatMap((r) => [r.pageId, r.afterEndPageId]).filter((x): x is string => x !== null);
  const pageRows = pageIds.length
    ? await dbx
        .select({ id: pages.id, name: pages.name, slug: pages.slug, isHome: pages.isHome, live: sql<boolean>`${pages.liveVersionId} IS NOT NULL AND ${pages.archivedAt} IS NULL`, host: pageDomains.host })
        .from(pages)
        .leftJoin(pageDomains, and(eq(pageDomains.id, pages.domainId), isNull(pageDomains.removedAt)))
        .where(inArray(pages.id, pageIds))
    : [];
  const domainIds = [...new Set(rows.map((r) => r.domainId).filter((x): x is string => x !== null))];
  const domainRows = domainIds.length
    ? await dbx.select({ id: pageDomains.id, host: pageDomains.host, serves: pageDomains.serves, state: pageDomains.state, removedAt: pageDomains.removedAt }).from(pageDomains).where(inArray(pageDomains.id, domainIds))
    : [];
  const askers = rows.flatMap((r) => [r.askedBy, r.passwordSetBy]).filter((x): x is string => x !== null);
  const who = askers.length ? await dbx.select({ id: users.id, name: users.name, kind: users.kind }).from(users).where(inArray(users.id, askers)) : [];
  return rows.map((link) => {
    const p = pageRows.find((x) => x.id === link.pageId) ?? null;
    const asker = who.find((u) => u.id === link.askedBy);
    const d = domainRows.find((x) => x.id === link.domainId);
    const domain: LinkDomain | null = d ? { id: d.id, host: d.host, serves: d.serves, state: d.state, removed: d.removedAt !== null } : null;
    const after = pageRows.find((x) => x.id === link.afterEndPageId) ?? null;
    return {
      link,
      fingerprint: linkFingerprint(link),
      goesTo: goesTo(link, p),
      page: p ? { id: p.id, name: p.name, live: p.live } : null,
      domain,
      shortAddress: shortAddressOf(link.code, domain),
      addressReady: !domain || (domain.state === "ready" && !domain.removed),
      ownAddress: ownShortAddress(link.code),
      ended: hasEnded(link),
      afterEnd: { goesTo: afterEndTo(link, after), page: after ? { id: after.id, name: after.name } : null },
      hasPassword: link.passwordHash !== null,
      passwordLockedToday: lockedToday(link, new Date()),
      passwordSetByName: who.find((u) => u.id === link.passwordSetBy)?.name ?? null,
      askedByName: asker?.name ?? null,
      askedByAgent: asker?.kind === "agent",
    };
  });
}

export async function getShortLink(dbx: DbOrTx, id: string): Promise<ShortLinkView | null> {
  const [row] = await dbx.select().from(shortLinks).where(eq(shortLinks.id, id)).limit(1);
  return row ? (await views(dbx, [row]))[0]! : null;
}

export type LinkShow = ShortLinkState | "ended";

/** `live` leaves the ended out. */
export async function listShortLinks(dbx: DbOrTx, opts: { state?: LinkShow; tag?: string; query?: string; limit?: number } = {}): Promise<ShortLinkView[]> {
  const ended = sql`${shortLinks.endsAt} IS NOT NULL AND ${shortLinks.endsAt} <= now()`;
  const state =
    opts.state === "ended"
      ? and(eq(shortLinks.state, "live"), ended)
      : opts.state === "live"
        ? and(eq(shortLinks.state, "live"), sql`NOT (${ended})`)
        : opts.state
          ? eq(shortLinks.state, opts.state)
          : undefined;
  const tag = opts.tag?.trim() ? sql`${cleanTag(opts.tag)} = ANY(${shortLinks.tags})` : undefined;
  const words = opts.query?.trim().slice(0, 120);
  const like = words ? `%${words.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const query = like ? sql`(${shortLinks.name} ILIKE ${like} OR ${shortLinks.code} ILIKE ${like})` : undefined;
  const rows = await dbx
    .select()
    .from(shortLinks)
    .where(and(state, tag, query))
    .orderBy(desc(shortLinks.createdAt), desc(shortLinks.id))
    .limit(Math.min(Math.max(opts.limit ?? 200, 1), 200));
  return views(dbx, rows);
}

export async function linkTagsInUse(dbx: DbOrTx): Promise<string[]> {
  const rows = (await dbx.execute(sql`SELECT t AS tag, count(*)::int AS n FROM short_links, unnest(tags) t GROUP BY t ORDER BY n DESC, t LIMIT 200`)) as unknown as Array<{ tag: string }>;
  return rows.map((r) => r.tag);
}

export async function linkClicks(dbx: DbOrTx, ids: readonly string[], days: ResultDays = 7, now = new Date()): Promise<Map<string, number>> {
  const out = new Map<string, number>(ids.map((id) => [id, 0]));
  if (!ids.length) return out;
  const from = utcDay(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - (days - 1) * 86_400_000));
  const rows = await dbx
    .select({ id: shortLinkClicks.linkId, clicks: sql<number>`sum(${shortLinkClicks.clicks})::int` })
    .from(shortLinkClicks)
    .where(and(inArray(shortLinkClicks.linkId, [...ids]), gte(shortLinkClicks.day, from)))
    .groupBy(shortLinkClicks.linkId);
  for (const r of rows) out.set(r.id, r.clicks);
  return out;
}

export async function linkClicksByDay(dbx: DbOrTx, id: string, days: ResultDays, now = new Date()): Promise<Array<{ day: string; clicks: number }>> {
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - (days - 1) * 86_400_000;
  const rows = await dbx
    .select({ day: sql<string>`${shortLinkClicks.day}::text`, clicks: shortLinkClicks.clicks })
    .from(shortLinkClicks)
    .where(and(eq(shortLinkClicks.linkId, id), gte(shortLinkClicks.day, utcDay(new Date(start)))));
  const on = new Map(rows.map((r) => [r.day, r.clicks]));
  return Array.from({ length: days }, (_, i) => {
    const day = utcDay(new Date(start + i * 86_400_000));
    return { day, clicks: on.get(day) ?? 0 };
  });
}

/**
 * Read at most every 30 seconds per code; the end is compared with the clock at each click. It says whether a
 * password is asked, never the hash.
 */
type KnownLink = { id: string; to: string | null; endsAt: number | null; after: string | null; password: boolean };
const known = new Map<string, { at: number; link: KnownLink | null }>();
const KNOWN_MS = 30_000;
function forgetLinks(): void {
  known.clear();
}

async function liveLink(db: Db, code: string, now: number): Promise<KnownLink | null> {
  const hit = known.get(code);
  if (hit && now - hit.at < KNOWN_MS) return hit.link;
  const [row] = await db.select().from(shortLinks).where(and(eq(shortLinks.code, code), eq(shortLinks.state, "live"))).limit(1);
  const view = row ? (await views(db, [row]))[0]! : null;
  const link = row && view ? { id: row.id, to: view.goesTo, endsAt: row.endsAt?.getTime() ?? null, after: view.afterEnd.goesTo, password: row.passwordHash !== null } : null;
  known.delete(code);
  known.set(code, { at: now, link });
  if (known.size > 2_000) known.delete(known.keys().next().value!);
  return link;
}

export type LinkVia = "qr" | "link";
export type LinkAnswer =
  | { kind: "redirect"; to: string; linkId: string; via: LinkVia }
  | { kind: "ended"; to: string | null; linkId: string; via: LinkVia }
  /** It asks for a password: the form, which names nothing of where it goes. */
  | { kind: "password"; linkId: string; via: LinkVia; to: string }
  | { kind: "gone" }
  | { kind: "too_many" };

/**
 * The code's shape is checked before anything is read. `qr` changes how the click is counted, never where it goes. A
 * password answer's `to` is for the right password's answer only, never shown.
 */
export async function answerShortLink(req: Request, rawCode: string, deps: { db?: Db; now?: () => number } = {}): Promise<LinkAnswer> {
  const db = deps.db ?? getDb();
  const ip = clientIp(req) ?? "unknown";
  if (!rateLimitInfo("growth-short-link", ip, LINK_LIMITS.redirect).ok) return { kind: "too_many" };
  let code: string;
  try {
    code = decodeURIComponent(rawCode).toLowerCase();
  } catch {
    return { kind: "gone" };
  }
  if (!CODE.test(code)) return { kind: "gone" };
  const now = (deps.now ?? Date.now)();
  const link = await liveLink(db, code, now);
  if (!link) return { kind: "gone" };
  const via: LinkVia = new URL(req.url).searchParams.has("qr") ? "qr" : "link";
  if (link.endsAt !== null && link.endsAt <= now) return { kind: "ended", to: link.after, linkId: link.id, via };
  if (!link.to) return { kind: "gone" };
  if (link.password) return { kind: "password", linkId: link.id, via, to: link.to };
  return { kind: "redirect", to: link.to, linkId: link.id, via };
}

/**
 * By the visit rules: not a program, a prefetch or a HEAD. Each part is reduced to one word and the request
 * forgotten.
 */
export async function countClick(db: Db, input: { linkId: string; req: Request; ip: string | null; via?: LinkVia; now?: Date }): Promise<boolean> {
  if (!countable(input.req, { signedInHere: false })) return false;
  if (!visitorMayCount("growth-short-link-count", input.ip)) return false;
  const day = utcDay(input.now ?? new Date());
  // The address is never given to the country lookup for a link that says no.
  const [link] = await db.select({ noCountries: shortLinks.noCountries }).from(shortLinks).where(eq(shortLinks.id, input.linkId)).limit(1);
  await db.execute(sql`
    INSERT INTO short_link_clicks (link_id, day, clicks) VALUES (${input.linkId}, ${day}, 1)
    ON CONFLICT (link_id, day) DO UPDATE SET clicks = short_link_clicks.clicks + 1`);
  // Loaded here, after the answer was sent (the count runs deferred), so the links' module graph stays as small as it was.
  const country = link && !link.noCountries ? (await import("@/lib/analytics/geo")).lookupPlace(input.ip, { regions: false }).country : null;
  await countParts(db, input.linkId, day, { from: fromOf(input.req.headers.get("referer"), input.linkId, day), device: deviceOf(input.req.headers), via: input.via ?? "link", country });
  return true;
}
