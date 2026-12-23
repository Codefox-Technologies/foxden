import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { stable } from "@/lib/campaigns/fingerprint";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { sites, users } from "@/lib/db/schema";
import { placeShowsForms } from "@/lib/forms/ask-pampas";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { nameOf } from "@/lib/outward/asker";
import { ASK_NOTE_MAX, SEND_BACK_MAX, siteReleaseFields } from "./held-changes";
import type { SiteRow } from "./sites";
import { SITE_CHANGE_REFUSE, SITE_REFUSE } from "./words";

/**
 * While the hold is on, a site a tool adds is switched off, answering nothing until a manager turns it on, bound to
 * the site as the card drew it. Turning a site off is never held.
 */

export function siteAskFingerprint(site: SiteRow): string {
  return createHash("sha256")
    .update(stable({ id: site.id, fields: siteReleaseFields(site, null).map((f) => [f.key, f.now]), asked: site.askedAt?.toISOString() ?? null }))
    .digest("base64url")
    .slice(0, 22);
}

const noteOf = (note: unknown): string | null => (typeof note === "string" && note.trim() ? note.trim().slice(0, ASK_NOTE_MAX) : null);

export function askedOff(by: User, note: unknown, now: Date): Pick<SiteRow, "switchedOffAt" | "askedBy" | "askedAt" | "askNote"> {
  return { switchedOffAt: now, askedBy: by.id, askedAt: now, askNote: noteOf(note) };
}

export async function tellSiteAsked(tx: Tx, by: User, site: SiteRow, made: boolean): Promise<void> {
  await tellManagers(tx, {
    topic: "asks",
    tone: "warning",
    title: made ? `${await nameOf(tx, by.id)} added the site ${site.name} and asks to turn it on` : `${await nameOf(tx, by.id)} asks to turn on the site ${site.name}`,
    body: "Your website shows nothing from it until you turn it on, or send it back with a reason.",
    href: `/sites/${site.id}`,
    groupKey: `site:${site.id}`,
  });
}

export async function waitingNewSites(dbx: DbOrTx): Promise<Array<{ site: SiteRow; askedByName: string | null; askedByAgent: boolean }>> {
  const rows = await dbx.select().from(sites).where(and(isNotNull(sites.askedAt), isNull(sites.archivedAt))).orderBy(asc(sites.askedAt), asc(sites.id));
  const askers = rows.map((r) => r.askedBy).filter((x): x is string => x !== null);
  const who = askers.length ? await dbx.select({ id: users.id, name: users.name, kind: users.kind }).from(users).where(inArray(users.id, askers)) : [];
  return rows.map((site) => {
    const asker = who.find((u) => u.id === site.askedBy);
    return { site, askedByName: asker?.name ?? null, askedByAgent: asker?.kind === "agent" };
  });
}

async function lockedOff(tx: Tx, id: string): Promise<Refused | SiteRow> {
  const [site] = await tx.select().from(sites).where(eq(sites.id, id)).for("update").limit(1);
  if (!site) return { error: SITE_REFUSE.notFound };
  if (site.archivedAt) return { error: SITE_REFUSE.archived };
  if (site.switchedOffAt === null) return { error: SITE_REFUSE.onAlready };
  return site;
}

export async function turnOnSite(db: Db, by: User, id: string, opts: { via: Via; fingerprint?: unknown; note?: unknown }): Promise<Refused | { site: SiteRow; waiting: boolean }> {
  const asks = await mustAsk(db, by, opts.via);
  if (!asks && !canManage(by)) return { error: SITE_REFUSE.manageTurnOn };
  return db.transaction(async (tx): Promise<Refused | { site: SiteRow; waiting: boolean }> => {
    const site = await lockedOff(tx, id);
    if ("error" in site) return site;
    if (asks) {
      if (site.askedAt) return { error: SITE_REFUSE.askedAlready };
      const now = new Date();
      const [row] = await tx.update(sites).set({ askedBy: by.id, askedAt: now, askNote: noteOf(opts.note), updatedAt: now }).where(eq(sites.id, id)).returning();
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "site.turn_on_asked", targetType: "site", targetId: id });
      await tellSiteAsked(tx, by, row!, false);
      return { site: row!, waiting: true };
    }
    if ((opts.via === "screen" || opts.fingerprint !== undefined) && opts.fingerprint !== siteAskFingerprint(site)) return { error: SITE_CHANGE_REFUSE.changed };
    const now = new Date();
    const [row] = await tx.update(sites).set({ switchedOffAt: null, askedBy: null, askedAt: null, askNote: null, updatedBy: by.id, updatedAt: now }).where(eq(sites.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "site.turned_on", targetType: "site", targetId: id, meta: site.askedBy ? { asked_by: site.askedBy } : {} });
    if (site.askedBy) await tellPerson(tx, site.askedBy, { topic: "answers", tone: "success", title: `${await nameOf(tx, by.id)} turned on your site ${site.name}`, body: "Your website shows its forms and guides now.", href: `/sites/${id}`, groupKey: `site:${id}` }, by.id);
    if (row!.formIds.length) await placeShowsForms(tx, id);
    return { site: row!, waiting: false };
  });
}

export async function sendBackNewSite(db: Db, by: User, id: string, reason: unknown, opts: { fingerprint?: unknown }): Promise<Refused | SiteRow> {
  if (by.kind !== "person") return { error: SITE_CHANGE_REFUSE.personOnly };
  const why = typeof reason === "string" ? reason.replace(/\s+/g, " ").trim() : "";
  if (!why) return { error: SITE_CHANGE_REFUSE.sayWhy };
  if (why.length > SEND_BACK_MAX) return { error: `Keep the reason under ${SEND_BACK_MAX} characters.` };
  return db.transaction(async (tx): Promise<Refused | SiteRow> => {
    const site = await lockedOff(tx, id);
    if ("error" in site || site.askedAt === null) return { error: SITE_CHANGE_REFUSE.noLongerWaiting };
    if (opts.fingerprint !== siteAskFingerprint(site)) return { error: SITE_CHANGE_REFUSE.changed };
    const [row] = await tx.update(sites).set({ askedBy: null, askedAt: null, askNote: null, updatedAt: new Date() }).where(eq(sites.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "site.sent_back", targetType: "site", targetId: id });
    await tellPerson(tx, site.askedBy, { topic: "answers", tone: "warning", title: `${await nameOf(tx, by.id)} sent back your site ${site.name}`, body: why, href: `/sites/${id}`, groupKey: `site:${id}` }, by.id);
    return row!;
  });
}
