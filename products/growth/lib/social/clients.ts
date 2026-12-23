import type { CheckOptions } from "@/lib/audit/write";
import { and, eq } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { socialClients } from "@/lib/db/schema";
import type { SocialClientNetwork } from "@/lib/db/schema/social";
import { newId } from "@/lib/ids";
import { HEAD } from "@/lib/brand/head";
import { openClientSecret, sealClientSecret } from "./box";
import { isSocialError, redact } from "./errors";

/**
 * Setting one hands over a secret, so it is a screen act and never a tool's. Nothing here answers a secret, and every
 * change writes an activity entry without it.
 */

export type AppSlot = { network: Exclude<SocialClientNetwork, "mastodon">; scope: string };
export const APP_SLOTS = {
  linkedinProfiles: { network: "linkedin", scope: "profiles" },
  linkedinPages: { network: "linkedin", scope: "pages" },
  meta: { network: "meta", scope: "default" },
  service: { network: "service", scope: "default" },
} as const satisfies Record<string, AppSlot>;

export const CLIENT_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} sets up a network's app, on Settings, Connections.`,
  noId: "Give the app's client id (or the posting service's name).",
  noSecret: "Give the app's secret (or the posting service's key). It is kept sealed and never shown again.",
  notSet: "That app is not set up yet.",
} as const;

export type ClientRow = typeof socialClients.$inferSelect;

/** One slot's row, or null. */
export async function clientOf(dbx: DbOrTx, slot: AppSlot): Promise<ClientRow | null> {
  const [row] = await dbx.select().from(socialClients).where(and(eq(socialClients.network, slot.network), eq(socialClients.scope, slot.scope))).limit(1);
  return row ?? null;
}

/** Null when it is not set or its secret no longer opens. */
export async function appOf(dbx: DbOrTx, slot: AppSlot): Promise<{ id: string; setAt: Date; clientId: string; secret: string; config: Record<string, unknown> } | null> {
  const row = await clientOf(dbx, slot);
  const secret = row?.secretBox ? openClientSecret(row.id, row.secretBox) : null;
  return row && secret ? { id: row.id, setAt: row.setAt, clientId: row.clientId, secret, config: row.config } : null;
}

/** Never its secret. */
export interface AppState {
  set: boolean;
  clientId: string | null;
  state: "not_set" | "unchecked" | "works" | "refused";
  detail: string | null;
  checkedAt: Date | null;
  setAt?: Date;
  setByName?: string | null;
  config: Record<string, unknown>;
}

export async function appState(dbx: DbOrTx, slot: AppSlot): Promise<AppState> {
  const row = await clientOf(dbx, slot);
  if (!row) return { set: false, clientId: null, state: "not_set", detail: null, checkedAt: null, config: {} };
  return { set: true, setAt: row.setAt, clientId: row.clientId, state: row.state, detail: row.stateDetail, checkedAt: row.checkedAt, config: row.config };
}

/** A manager, on the screen. */
export async function setApp(db: Db, by: User, slot: AppSlot, input: { clientId: unknown; secret: unknown; config?: Record<string, unknown> }, now: Date = new Date()): Promise<Refused | AppState> {
  if (by.kind === "agent" || !canManage(by)) return { error: CLIENT_REFUSE.manage };
  const clientId = typeof input.clientId === "string" ? input.clientId.trim() : "";
  const secret = typeof input.secret === "string" ? input.secret.trim() : "";
  if (!clientId || clientId.length > 300) return { error: CLIENT_REFUSE.noId };
  const have = await clientOf(db, slot);
  if (!secret && !have?.secretBox) return { error: CLIENT_REFUSE.noSecret };
  if (secret.length > 2000) return { error: CLIENT_REFUSE.noSecret };
  await db.transaction(async (tx) => {
    const id = have?.id ?? newId("scl");
    const row = { clientId, ...(secret ? { secretBox: sealClientSecret(id, secret) } : {}), config: input.config ?? have?.config ?? {}, state: "unchecked" as const, stateDetail: null, checkedAt: null, setBy: by.id, setAt: now };
    if (have) await tx.update(socialClients).set(row).where(eq(socialClients.id, id));
    else await tx.insert(socialClients).values({ id, network: slot.network, scope: slot.scope, madeBy: "person", ...row, secretBox: row.secretBox ?? null });
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "social.client_set", targetType: "social_client", targetId: id, meta: { network: slot.network, scope: slot.scope } });
  });
  return appState(db, slot);
}

/** Accounts it granted stay until they are checked, and then need a new sign-in. */
export async function clearApp(db: Db, by: User, slot: AppSlot): Promise<Refused | AppState> {
  if (by.kind === "agent" || !canManage(by)) return { error: CLIENT_REFUSE.manage };
  const have = await clientOf(db, slot);
  if (!have) return { error: CLIENT_REFUSE.notSet };
  await db.transaction(async (tx) => {
    await tx.delete(socialClients).where(eq(socialClients.id, have.id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "social.client_cleared", targetType: "social_client", targetId: have.id, meta: { network: slot.network, scope: slot.scope } });
  });
  return appState(db, slot);
}

/** Never keeps a secret. */
export async function checkApp(db: Db, by: User, slot: AppSlot, check: (app: NonNullable<Awaited<ReturnType<typeof appOf>>>) => Promise<{ works: boolean; detail: string | null }>, now: Date = new Date(), options: CheckOptions = {}): Promise<Refused | AppState> {
  if (by.kind === "agent" || !canManage(by)) return { error: CLIENT_REFUSE.manage };
  const app = await appOf(db, slot);
  if (!app) return { error: CLIENT_REFUSE.notSet };
  let said: { works: boolean; detail: string | null };
  try {
    said = await check(app);
  } catch (err) {
    if (!isSocialError(err)) throw err;
    if (["transient", "rate_limited", "in_doubt"].includes(err.kind)) {
      return { error: "The check could not finish. Try again in a minute." };
    }
    said = { works: false, detail: err.detail };
  }
  const saved = await db.transaction(async (tx) => {
    const [updated] = await tx.update(socialClients).set({ state: said.works ? "works" : "refused", stateDetail: said.detail ? redact(said.detail) : null, checkedAt: now }).where(and(eq(socialClients.id, app.id), eq(socialClients.setAt, app.setAt))).returning({ id: socialClients.id });
    if (!updated) return false;
    if (!options.batch) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "social.client_checked", targetType: "social_client", targetId: app.id, meta: { network: slot.network, scope: slot.scope, works: said.works } });
    return true;
  });
  if (!saved) return { error: "The connection changed during the check. Check the new settings." };
  return appState(db, slot);
}
