import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { stable } from "@/lib/campaigns/fingerprint";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { forms, guides, siteChanges, sites, users } from "@/lib/db/schema";
import { testimonialsById, testimonialUse } from "@/lib/feedback/testimonials";
import { placeShowsForms } from "@/lib/forms/ask-pampas";
import { newId } from "@/lib/ids";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { nameOf } from "@/lib/outward/asker";
import { opensWords, popupOf, popupSummary, type SitePopup } from "./popup-rules";
import { wallsOf, type SiteWall } from "./walls";
import type { SiteInput, SiteRow } from "./sites";
import { SITE_CHANGE_REFUSE, SITE_REFUSE } from "./words";

/**
 * A live site is public, so while the hold is on a tool's change to its public parts waits here for a person, bound
 * to what they saw. Where it answers (addresses, privacy notice) is a manager's to release: it decides which websites
 * may send addresses to Growth.
 */

export const PUBLIC_SITE_PARTS = ["origins", "privacyUrl", "formIds", "guideIds", "popup", "popupOn", "walls"] as const;
export type PublicSitePart = (typeof PUBLIC_SITE_PARTS)[number];

export const PART_WORDS: Record<PublicSitePart, string> = {
  origins: "Addresses",
  privacyUrl: "Privacy notice",
  formIds: "Sign-up forms",
  guideIds: "Guides",
  popup: "Pop-up",
  popupOn: "Pop-up on",
  walls: "Testimonial walls",
};

const WHERE_PARTS: readonly PublicSitePart[] = ["origins", "privacyUrl"];

export const SEND_BACK_MAX = 300;
export const ASK_NOTE_MAX = 500;

export type SiteChangeRow = typeof siteChanges.$inferSelect;

export const publicPartsOf = (site: SiteRow): Record<PublicSitePart, unknown> => Object.fromEntries(PUBLIC_SITE_PARTS.map((k) => [k, site[k]])) as Record<PublicSitePart, unknown>;

/** A release card shows every field its fingerprint covers, as it stands and as the release would make it. */
export interface SiteReleaseField {
  key: string;
  label: string;
  now: unknown;
  asked: unknown;
  changed: boolean;
}

const POPUP_FIELDS: ReadonlyArray<{ key: string; label: string; of: (p: SitePopup) => unknown }> = [
  { key: "popup.piece", label: "Pop-up offers", of: (p) => p.piece },
  { key: "popup.heading", label: "Pop-up heading", of: (p) => p.heading },
  { key: "popup.line", label: "Pop-up line", of: (p) => p.line },
  { key: "popup.image", label: "Pop-up picture", of: (p) => p.image },
  { key: "popup.opens", label: "Pop-up opens", of: (p) => ({ opens: p.opens, seconds: p.seconds, percent: p.percent }) },
  { key: "popup.where", label: "Pop-up shows on", of: (p) => ({ where: p.where, paths: p.paths }) },
  { key: "popup.devices", label: "Pop-up screens", of: (p) => p.devices },
  { key: "popup.remember", label: "Pop-up remembers an answer", of: (p) => ({ remember: p.remember, days: p.days, afterYes: p.rememberAfterYes }) },
];

/**
 * The pop-up's fields count while a visitor could see it. One that is off and stays off binds nothing: turning it on
 * is a release of its own.
 */
export function siteReleaseFields(site: SiteRow, change: Record<string, unknown> | null): SiteReleaseField[] {
  const asked = { ...publicPartsOf(site), ...(change ?? {}) } as Record<PublicSitePart, unknown>;
  const field = (key: string, label: string, now: unknown, to: unknown): SiteReleaseField => ({ key, label, now, asked: to, changed: stable(now) !== stable(to) });
  const out: SiteReleaseField[] = [];
  for (const part of PUBLIC_SITE_PARTS) {
    if (part === "walls") {
      out.push(...wallReleaseFields(wallsOf(site.walls), wallsOf(asked.walls), field));
      continue;
    }
    if (part !== "popup") {
      out.push(field(part, PART_WORDS[part], site[part], asked[part]));
      continue;
    }
    const seen = site.popupOn || asked.popupOn === true || (change !== null && "popup" in change);
    if (!seen) continue;
    const now = popupOf(site.popup);
    const to = popupOf(asked.popup);
    for (const f of POPUP_FIELDS) out.push(field(f.key, f.label, f.of(now), f.of(to)));
  }
  return out;
}

/**
 * Each testimonial's words and name exactly as the website draws them. A wall's name is the team's alone and binds
 * nothing.
 */
const WALL_FIELDS: ReadonlyArray<{ part: string; label: string; of: (w: SiteWall) => unknown }> = [
  { part: "heading", label: "heading", of: (w) => w.heading },
  { part: "testimonials", label: "testimonials", of: (w) => w.testimonialIds },
  { part: "layout", label: "layout", of: (w) => w.layout },
  { part: "where", label: "where it shows", of: (w) => w.key },
];

function wallReleaseFields(now: readonly SiteWall[], asked: readonly SiteWall[], field: (key: string, label: string, now: unknown, to: unknown) => SiteReleaseField): SiteReleaseField[] {
  const keys = [...now.map((w) => w.key), ...asked.map((w) => w.key).filter((k) => !now.some((w) => w.key === k))];
  if (keys.length === 0) return [field("walls", PART_WORDS.walls, [], [])];
  return keys.flatMap((key) => {
    const a = now.find((w) => w.key === key) ?? null;
    const b = asked.find((w) => w.key === key) ?? null;
    const name = (b ?? a)!.name;
    return WALL_FIELDS.map((f) => field(`walls.${key}.${f.part}`, `${name}: ${f.label}`, a ? f.of(a) : null, b ? f.of(b) : null));
  });
}

function wallFieldText(part: string, value: unknown, names: ReadonlyMap<string, string>): string {
  if (value === null || value === undefined) return "No such wall";
  if (part === "heading") return typeof value === "string" && value ? value : "(no heading)";
  if (part === "layout") return value === "list" ? "List" : "Grid";
  if (part === "testimonials") {
    const ids = Array.isArray(value) ? value.map(String) : [];
    return ids.length ? ids.map((id) => names.get(id) ?? "A testimonial that may not be shown now: left out").join("; ") : "(none)";
  }
  return `Where its placeholder, key ${String(value)}, is`;
}

export async function releaseNames(dbx: DbOrTx, site: SiteRow, change: Record<string, unknown> | null): Promise<Map<string, string>> {
  const asked = (change ?? {}) as { formIds?: string[]; guideIds?: string[]; walls?: unknown };
  const ids = [...new Set([...site.formIds, ...site.guideIds, ...(asked.formIds ?? []), ...(asked.guideIds ?? [])])];
  const named = ids.length ? [...(await dbx.select({ id: forms.id, name: forms.name }).from(forms).where(inArray(forms.id, ids))), ...(await dbx.select({ id: guides.id, name: guides.name }).from(guides).where(inArray(guides.id, ids)))] : [];
  const out = new Map(named.map((n) => [n.id, n.name]));
  const quoted = [...new Set([...wallsOf(site.walls), ...wallsOf(asked.walls)].flatMap((w) => w.testimonialIds))];
  for (const [id, t] of await testimonialsById(dbx, quoted)) {
    if (!testimonialUse(t).ok) continue;
    // Exactly what the website's wall draws: never the detail line.
    out.set(id, `\u201c${t.text}\u201d${t.shownAs ? ` ${t.shownAs}` : " (no name)"}`);
  }
  return out;
}

export function releaseFieldText(key: string, value: unknown, names: ReadonlyMap<string, string>): string {
  if (key.startsWith("walls.")) return wallFieldText(key.split(".")[2] ?? "", value, names);
  if (!key.startsWith("popup.")) return partText(key as PublicSitePart, value, names);
  const v = value as Record<string, unknown> | string | null;
  switch (key) {
    case "popup.piece":
      return v && typeof v === "object" ? (names.get(String(v.id)) ?? "One no longer live") : "Nothing yet";
    case "popup.heading":
    case "popup.line":
      return typeof v === "string" && v ? v : "(none)";
    case "popup.image":
      return typeof v === "string" && v ? "A picture from your images" : "No picture";
    case "popup.opens":
      return opensWords(v as Pick<SitePopup, "opens" | "seconds" | "percent">).replace(/^./, (c) => c.toUpperCase());
    case "popup.where": {
      const w = v as Pick<SitePopup, "where" | "paths">;
      return w.where === "all" ? "Every page" : w.where === "only" ? `Pages starting ${w.paths.join(", ")}` : `Every page but ${w.paths.join(", ")}`;
    }
    case "popup.devices":
      return v === "wide" ? "Wide screens only" : "Every screen";
    case "popup.remember": {
      const r = v as Pick<SitePopup, "remember" | "days"> & { afterYes: boolean };
      return r.remember !== "days" ? "For the visit" : r.afterYes ? `For ${r.days} days, only after the consent banner's yes` : `For ${r.days} days, unless the consent banner says no`;
    }
    default:
      return String(value ?? "");
  }
}

export function siteReleaseRows(site: SiteRow, change: Record<string, unknown> | null, names: ReadonlyMap<string, string>): Array<{ label: string; now: string; asked: string; changed: boolean; picture?: { now: string; asked: string } }> {
  const fields = siteReleaseFields(site, change);
  return [...fields.filter((f) => f.changed), ...fields.filter((f) => !f.changed)].map((f) => ({
    label: f.label,
    now: releaseFieldText(f.key, f.now, names),
    asked: releaseFieldText(f.key, f.asked, names),
    changed: f.changed,
    ...(f.key === "popup.image" ? { picture: { now: String(f.now ?? ""), asked: String(f.asked ?? "") } } : {}),
  }));
}

/** What a person looked at before releasing a held change: the change, and every field the card drew as it stood. */
export function siteChangeFingerprint(change: Pick<SiteChangeRow, "id" | "change">, site: SiteRow): string {
  const fields = siteReleaseFields(site, change.change as Record<string, unknown>).map((f) => [f.key, f.now]);
  return createHash("sha256").update(stable({ id: change.id, change: change.change, fields })).digest("base64url").slice(0, 22);
}

const columnOf = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** The change that waits on a site, or null. */
export async function openSiteChange(dbx: DbOrTx, siteId: string): Promise<SiteChangeRow | null> {
  const [row] = await dbx.select().from(siteChanges).where(and(eq(siteChanges.siteId, siteId), isNull(siteChanges.answeredAt))).limit(1);
  return row ?? null;
}

/** Hold a tool's change to a live site's public parts, in the caller's transaction: refused while one already waits. */
export async function holdSiteChange(tx: Tx, by: User, site: SiteRow, change: Partial<Record<PublicSitePart, unknown>>, note?: unknown): Promise<Refused | SiteChangeRow> {
  if (await openSiteChange(tx, site.id)) return { error: SITE_REFUSE.waitsAlready };
  const fields = Object.keys(change).sort();
  const askNote = typeof note === "string" && note.trim() ? note.trim().slice(0, ASK_NOTE_MAX) : null;
  const [row] = await tx.insert(siteChanges).values({ id: newId("sch"), siteId: site.id, change, fields, askedBy: by.id, askNote }).returning();
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "site.change_asked", targetType: "site", targetId: site.id, meta: { fields: fields.map(columnOf).join(",") } });
  await tellManagers(tx, {
    topic: "asks",
    tone: "warning",
    title: `${await nameOf(tx, by.id)} asks to change the site ${site.name}`,
    body: "What your website shows, or where it answers, waits for you: release the change, or send it back with a reason.",
    href: `/sites/${site.id}`,
    groupKey: `site:${site.id}`,
  });
  return row!;
}

export async function waitingSiteChanges(dbx: DbOrTx): Promise<Array<{ change: SiteChangeRow; site: SiteRow; askedByName: string | null; askedByAgent: boolean }>> {
  const rows = await dbx.select({ change: siteChanges, site: sites }).from(siteChanges).innerJoin(sites, eq(sites.id, siteChanges.siteId)).where(isNull(siteChanges.answeredAt)).orderBy(asc(siteChanges.askedAt));
  const askers = rows.map((r) => r.change.askedBy).filter((x): x is string => x !== null);
  const who = askers.length ? await dbx.select({ id: users.id, name: users.name, kind: users.kind }).from(users).where(inArray(users.id, askers)) : [];
  return rows.map((r) => {
    const asker = who.find((u) => u.id === r.change.askedBy);
    return { ...r, askedByName: asker?.name ?? null, askedByAgent: asker?.kind === "agent" };
  });
}

async function lockedChange(tx: Tx, changeId: string): Promise<Refused | { change: SiteChangeRow; site: SiteRow }> {
  const [change] = await tx.select().from(siteChanges).where(eq(siteChanges.id, changeId)).for("update").limit(1);
  if (!change || change.answeredAt) return { error: SITE_CHANGE_REFUSE.noLongerWaiting };
  const [site] = await tx.select().from(sites).where(eq(sites.id, change.siteId)).for("update").limit(1);
  if (!site || site.archivedAt) return { error: SITE_CHANGE_REFUSE.noLongerWaiting };
  return { change, site };
}

/**
 * Release a held change: a person's act, carrying the fingerprint the card drew. Read again against the site as it
 * stands (each form and guide must still be live, an address still the site's alone).
 */
export async function releaseSiteChange(
  db: Db,
  by: User,
  changeId: string,
  opts: { fingerprint?: unknown },
  readChange: (dbx: DbOrTx, base: SiteRow, input: SiteInput) => Promise<Refused | Partial<typeof sites.$inferInsert>>,
): Promise<Refused | { site: SiteRow; change: SiteChangeRow }> {
  if (by.kind !== "person") return { error: SITE_CHANGE_REFUSE.personOnly };
  return db.transaction(async (tx): Promise<Refused | { site: SiteRow; change: SiteChangeRow }> => {
    const found = await lockedChange(tx, changeId);
    if ("error" in found) return found;
    const { change, site } = found;
    if (change.fields.some((f) => (WHERE_PARTS as readonly string[]).includes(f)) && !canManage(by)) return { error: SITE_CHANGE_REFUSE.manageWhere };
    if (opts.fingerprint !== siteChangeFingerprint(change, site)) return { error: SITE_CHANGE_REFUSE.changed };
    const set = await readChange(tx, site, change.change as SiteInput);
    if ("error" in set) return set;
    const now = new Date();
    const [row] = await tx.update(sites).set({ ...set, updatedBy: by.id, updatedAt: now }).where(eq(sites.id, site.id)).returning();
    if (row!.formIds.length && ("formIds" in set || "origins" in set)) await placeShowsForms(tx, site.id);
    const [answered] = await tx.update(siteChanges).set({ answer: "released", answeredBy: by.id, answeredAt: now }).where(eq(siteChanges.id, changeId)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "site.change_released", targetType: "site", targetId: site.id, meta: { fields: change.fields.map(columnOf).join(","), asked_by: change.askedBy } });
    await tellPerson(tx, change.askedBy, { topic: "answers", tone: "success", title: `${await nameOf(tx, by.id)} released your change to ${site.name}`, body: "Your website shows it now.", href: `/sites/${site.id}`, groupKey: `site:${site.id}` }, by.id);
    return { site: row!, change: answered! };
  });
}

export async function sendBackSiteChange(db: Db, by: User, changeId: string, reason: unknown): Promise<Refused | { site: SiteRow; change: SiteChangeRow }> {
  if (by.kind !== "person") return { error: SITE_CHANGE_REFUSE.personOnly };
  const why = typeof reason === "string" ? reason.replace(/\s+/g, " ").trim() : "";
  if (!why) return { error: SITE_CHANGE_REFUSE.sayWhy };
  if (why.length > SEND_BACK_MAX) return { error: `Keep the reason under ${SEND_BACK_MAX} characters.` };
  return db.transaction(async (tx): Promise<Refused | { site: SiteRow; change: SiteChangeRow }> => {
    const found = await lockedChange(tx, changeId);
    if ("error" in found) return found;
    const { change, site } = found;
    const [answered] = await tx.update(siteChanges).set({ answer: "sent_back", answeredBy: by.id, answeredAt: new Date(), answerNote: why }).where(eq(siteChanges.id, changeId)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "site.change_sent_back", targetType: "site", targetId: site.id });
    await tellPerson(tx, change.askedBy, { topic: "answers", tone: "warning", title: `${await nameOf(tx, by.id)} sent back your change to ${site.name}`, body: why, href: `/sites/${site.id}`, groupKey: `site:${site.id}` }, by.id);
    return { site, change: answered! };
  });
}

export async function closeSiteChange(tx: Tx, by: User, siteId: string): Promise<void> {
  await tx.update(siteChanges).set({ answer: "closed", answeredBy: by.id, answeredAt: new Date() }).where(and(eq(siteChanges.siteId, siteId), isNull(siteChanges.answeredAt)));
}

export function partText(part: PublicSitePart, value: unknown, names: ReadonlyMap<string, string>): string {
  if (part === "popupOn") return value === true ? "On" : "Off";
  if (part === "popup") return popupSummary(popupOf(value), names);
  if (part === "walls") {
    const walls = wallsOf(value);
    return walls.length ? walls.map((w) => `${w.name} (${w.testimonialIds.length === 1 ? "1 testimonial" : `${w.testimonialIds.length} testimonials`}, ${w.layout})`).join("; ") : "(none)";
  }
  if (value === null || value === undefined || value === "") return "(none)";
  if (Array.isArray(value)) {
    if (value.length === 0) return "(none)";
    return part === "origins" ? value.join(", ") : value.map((id) => names.get(String(id)) ?? "One no longer live").join(", ");
  }
  return String(value);
}
