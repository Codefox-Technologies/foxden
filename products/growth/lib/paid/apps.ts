import { and, eq, inArray, ne } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { adAccounts, adConnections, adPlatformApps, type AdConnectionPlatform } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { APP_SLOTS, appOf } from "@/lib/social/clients";
import { openAppSecret, sealAppSecret, sealCredentials } from "./box";
import { LIMITS } from "./platforms/limits";
import { practiceOn } from "./platforms/practice";
import { isAdPlatformError } from "./platforms/types";
import { probeKey } from "./platforms/zernio";
import { NOT_YET, ZERNIO_REFUSE } from "./words";

/**
 * One Zernio key reaches every ad platform. It may be copied from Social networks by a person's press; afterwards
 * changing one never changes the other. Every save is a person's on the screen (no tool carries a key), and nothing
 * here answers the key.
 */

export type AppStateWord = "not_set" | "unchecked" | "works" | "refused";
export const APP_STATE_WORDS: Readonly<Record<AppStateWord, string>> = { not_set: "Not set", unchecked: "Set, not checked", works: "Works", refused: "Refused" };

export interface ZernioSetup {
  state: AppStateWord;
  detail: string | null;
  checkedAt: Date | null;
  fromSocial: boolean;
  socialHasKey: boolean;
}

async function zernioRow(dbx: DbOrTx) {
  const [row] = await dbx.select().from(adPlatformApps).where(eq(adPlatformApps.platform, "zernio")).limit(1);
  return row ?? null;
}

/**
 * The posting services keep the company's chosen service in the slot's `config.service` (or its name as the slot's
 * client id); an older install had only Zernio there. Read here as data, so both work.
 */
export async function socialZernioKey(dbx: DbOrTx): Promise<string | null> {
  const app = await appOf(dbx, APP_SLOTS.service);
  if (!app) return null;
  // A named service is Zernio only by that name; any other (one added later too) never has its key sent to Zernio.
  if (typeof app.config.service === "string") return app.config.service === "zernio" ? app.secret : null;
  return app.clientId === "upload_post" || app.clientId === "outstand" ? null : app.secret;
}

/** Never the key. */
export async function zernioSetup(dbx: DbOrTx): Promise<ZernioSetup> {
  const [row, social] = await Promise.all([zernioRow(dbx), socialZernioKey(dbx)]);
  return {
    state: row?.secretBox ? row.state : "not_set",
    detail: row?.secretBox ? row.stateDetail : null,
    checkedAt: row?.checkedAt ?? null,
    fromSocial: row?.config.from === "social",
    socialHasKey: social !== null,
  };
}

/** The Zernio key, opened, for a connection to hold; null while none is set (or it no longer opens). */
export async function zernioKey(dbx: DbOrTx): Promise<string | null> {
  const row = await zernioRow(dbx);
  return row?.secretBox ? openAppSecret(row.id, row.secretBox) : null;
}

const managerOnly = (by: User) => (by.kind === "agent" || !canManage(by) ? ZERNIO_REFUSE.manage : null);

/**
 * Each Zernio connection holds the key sealed under its own id, so a new key is handed to every one of them, and a
 * connection Zernio refused for its old key works again.
 */
async function setKey(db: Db, by: User, key: string, from: "pasted" | "social", now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    const have = await zernioRow(tx);
    const id = have?.id ?? newId("apa");
    const row = { secretBox: sealAppSecret(id, key), config: { from }, state: "unchecked" as const, stateDetail: null, checkedAt: null, setBy: by.id, setAt: now };
    if (have) await tx.update(adPlatformApps).set(row).where(eq(adPlatformApps.id, id));
    else await tx.insert(adPlatformApps).values({ id, platform: "zernio", clientId: "", ...row });
    const live = await tx.select().from(adConnections).where(and(eq(adConnections.platform, "zernio"), ne(adConnections.state, "disconnected")));
    for (const c of live) {
      const back = c.state === "broken" && c.brokenReason === "auth_revoked";
      await tx.update(adConnections).set({ credentialBox: sealCredentials(c.id, { key }), ...(back ? { state: "connected" as const, brokenReason: null, brokenAt: null } : {}) }).where(eq(adConnections.id, c.id));
    }
    if (live.length) await tx.update(adAccounts).set({ checkedAt: null }).where(inArray(adAccounts.connectionId, live.map((c) => c.id)));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.platform_set", targetType: "ad_platform", targetId: id, meta: { platform: "zernio", from } });
  });
}

export async function setZernioKey(db: Db, by: User, input: { key: unknown }, now: Date = new Date()): Promise<Refused | { saved: true }> {
  const refused = managerOnly(by);
  if (refused) return { error: refused };
  const key = typeof input.key === "string" ? input.key.trim() : "";
  if (!key || key.length > 2000 || /\s/.test(key)) return { error: ZERNIO_REFUSE.key };
  await setKey(db, by, key, "pasted", now);
  return { saved: true };
}

/** A person's press, never a tool's. */
export async function useSocialZernioKey(db: Db, by: User, now: Date = new Date()): Promise<Refused | { saved: true }> {
  const refused = managerOnly(by);
  if (refused) return { error: refused };
  const key = await socialZernioKey(db);
  if (!key) return { error: ZERNIO_REFUSE.noSocialKey };
  await setKey(db, by, key, "social", now);
  return { saved: true };
}

/** Keeps what Zernio said, never the key. */
export async function checkZernioKey(db: Db, by: User, now: Date = new Date(), batch = false): Promise<Refused | ZernioSetup> {
  const refused = managerOnly(by);
  if (refused) return { error: refused };
  const row = await zernioRow(db);
  const key = row?.secretBox ? openAppSecret(row.id, row.secretBox) : null;
  if (!row || !key) return { error: ZERNIO_REFUSE.notSet };
  let said: { works: boolean; detail: string | null };
  try {
    said = await probeKey(key);
  } catch (err) {
    if (!isAdPlatformError(err)) throw err;
    return { error: `Zernio did not answer: ${err.detail} Try again in a minute.` };
  }
  const saved = await db.transaction(async (tx) => {
    const [updated] = await tx.update(adPlatformApps).set({ state: said.works ? "works" : "refused", stateDetail: said.detail, checkedAt: now }).where(and(eq(adPlatformApps.id, row.id), eq(adPlatformApps.setAt, row.setAt))).returning({ id: adPlatformApps.id });
    if (!updated) return false;
    if (!batch) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.platform_checked", targetType: "ad_platform", targetId: row.id, meta: { platform: "zernio", works: said.works } });
    return true;
  });
  if (!saved) return { error: "The key changed during the check. Check the new key." };
  return zernioSetup(db);
}

export type TilePlatform = Exclude<AdConnectionPlatform, "zernio">;

export interface ConnectTile {
  platform: TilePlatform;
  label: string;
  how: string;
  unavailable: string | null;
}

const HOW_ZERNIO = (label: string) => `Through Zernio: choose the ${label} accounts the company linked there.`;
const PRACTICE_HOW = "A practice sign-in: practice accounts that stand in for each platform. Nothing leaves this server.";

export async function connectTiles(dbx: DbOrTx): Promise<ConnectTile[]> {
  const keySet = (await zernioRow(dbx))?.secretBox != null;
  const four = (["google", "meta", "linkedin", "microsoft"] as const).map((platform) => ({ platform, label: LIMITS[platform].label, how: HOW_ZERNIO(LIMITS[platform].label), unavailable: keySet ? null : NOT_YET.zernio(LIMITS[platform].label) }));
  return [...(practiceOn() ? [{ platform: "practice" as const, label: "Practice platform", how: PRACTICE_HOW, unavailable: null }] : []), ...four];
}
