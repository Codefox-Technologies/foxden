import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { stable } from "@/lib/campaigns/fingerprint";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { sites } from "@/lib/db/schema";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { holdSiteChange, type SiteChangeRow } from "./held-changes";
import { popupOf } from "./popup-rules";
import { getSite, readSiteChange, siteAnswers, type SiteRow } from "./sites";
import { SITE_POPUP_REFUSE, SITE_REFUSE } from "./words";

export * from "./popup-rules";

const refused = (v: unknown): v is Refused => typeof v === "object" && v !== null && "error" in v;

/**
 * The pages a visitor reads are matched in the loader, so the server never learns them. A tool turning it on is
 * always an ask while the hold is on, and so is a tool's change while visitors can see it; turning it off is never
 * held.
 */

export function popupFingerprint(site: Pick<SiteRow, "id" | "popup" | "formIds" | "guideIds" | "privacyUrl">): string {
  return createHash("sha256")
    .update(stable({ id: site.id, popup: popupOf(site.popup), formIds: site.formIds, guideIds: site.guideIds, privacy: site.privacyUrl }))
    .digest("base64url")
    .slice(0, 22);
}

type Waits = { id: string; fields: string[] } | null;
const waitsOf = (row: SiteChangeRow | null): Waits => (row ? { id: row.id, fields: row.fields.map((f) => f.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)) } : null);

async function current(db: DbOrTx, id: string): Promise<Refused | SiteRow> {
  const site = await getSite(db, id);
  if (!site) return { error: SITE_REFUSE.notFound };
  if (site.archivedAt) return { error: SITE_REFUSE.archived };
  return site;
}

export async function setPopup(db: Db, by: User, id: string, input: unknown, opts: { via: Via; note?: unknown }): Promise<Refused | { site: SiteRow; changed: boolean; waiting: Waits }> {
  return db.transaction((tx) => setPopupIn(tx, by, id, input, opts));
}

export async function setPopupIn(tx: Tx, by: User, id: string, input: unknown, opts: { via: Via; note?: unknown }): Promise<Refused | { site: SiteRow; changed: boolean; waiting: Waits }> {
  const site = await current(tx, id);
  if (refused(site)) return site;
  const change = await readSiteChange(tx, site, { popup: input });
  if (refused(change)) return change;
  if (JSON.stringify(popupOf(change.popup)) === JSON.stringify(popupOf(site.popup))) return { site, changed: false, waiting: null };
  const asks = await mustAsk(tx, by, opts.via);
  // Decided on the site as it stands under its lock.
  const [locked] = await tx.select().from(sites).where(eq(sites.id, id)).for("update").limit(1);
  if (!locked || locked.archivedAt) return { error: SITE_REFUSE.archived };
  if (asks && siteAnswers(locked) && locked.popupOn) {
    const asked = await holdSiteChange(tx, by, locked, { popup: change.popup }, opts.note);
    if (refused(asked)) return asked;
    return { site: locked, changed: false, waiting: waitsOf(asked) };
  }
  const [row] = await tx.update(sites).set({ popup: change.popup, updatedBy: by.id, updatedAt: new Date() }).where(and(eq(sites.id, id), isNull(sites.archivedAt))).returning();
  if (!row) return { error: SITE_REFUSE.archived };
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "site.popup_changed", targetType: "site", targetId: id });
  return { site: row, changed: true, waiting: null };
}

/** A person carries the fingerprint the page drew, so what opens is what they looked at. */
export async function turnOnPopup(db: Db, by: User, id: string, opts: { via: Via; fingerprint?: unknown; note?: unknown }): Promise<Refused | { site: SiteRow; changed: boolean; waiting: Waits }> {
  const site = await current(db, id);
  if (refused(site)) return site;
  if (site.popupOn) return { site, changed: false, waiting: null };
  const change = await readSiteChange(db, site, { popupOn: true });
  if (refused(change)) return change;
  const asks = await mustAsk(db, by, opts.via);
  return db.transaction(async (tx) => {
    // Checked against the pop-up as it stands under the site's lock.
    const [locked] = await tx.select().from(sites).where(eq(sites.id, id)).for("update").limit(1);
    if (!locked || locked.archivedAt) return { error: SITE_REFUSE.archived };
    if (locked.popupOn) return { site: locked, changed: false, waiting: null };
    if (!asks && (opts.via === "screen" || opts.fingerprint !== undefined) && opts.fingerprint !== popupFingerprint(locked)) return { error: SITE_POPUP_REFUSE.changed };
    const again = await readSiteChange(tx, locked, { popupOn: true });
    if (refused(again)) return again;
    if (asks) {
      const asked = await holdSiteChange(tx, by, locked, { popupOn: true }, opts.note);
      if (refused(asked)) return asked;
      return { site: locked, changed: false, waiting: waitsOf(asked) };
    }
    const [row] = await tx.update(sites).set({ popupOn: true, updatedBy: by.id, updatedAt: new Date() }).where(and(eq(sites.id, id), isNull(sites.archivedAt), eq(sites.popupOn, false))).returning();
    if (!row) return { site, changed: false, waiting: null };
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "site.popup_turned_on", targetType: "site", targetId: id });
    return { site: row, changed: true, waiting: null };
  });
}

export async function turnOffPopup(db: Db, by: User, id: string): Promise<Refused | { site: SiteRow; changed: boolean }> {
  const site = await current(db, id);
  if (refused(site)) return site;
  if (!site.popupOn) return { site, changed: false };
  return db.transaction(async (tx) => {
    const [row] = await tx.update(sites).set({ popupOn: false, updatedBy: by.id, updatedAt: new Date() }).where(and(eq(sites.id, id), eq(sites.popupOn, true))).returning();
    if (!row) return { site, changed: false };
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "site.popup_turned_off", targetType: "site", targetId: id });
    return { site: row, changed: true };
  });
}

