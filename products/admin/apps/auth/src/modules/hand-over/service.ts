import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  HAND_OVER_PRODUCTS,
  handOverAnswerSchema,
  holdingsAnswerSchema,
  type HandOverAnswer,
  type HandOverProduct,
  type HoldingsAnswer,
} from "@codefox/shared/contracts/hand-over.ts";
import { holdingsMove, holdingsRead } from "@codefox/shared/suite/admin-messages.ts";
import type { SuiteMessage } from "@codefox/shared/suite/message.ts";
import { feedSecretFor } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { appGrants, appIdentities, identities } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { productOrigin } from "@/modules/mirror/service";
import { askProduct } from "@/modules/suite-ask";

/**
 * Asked for when an Owner opens the page; Admin stores none of it. An answer is counts: no title of anything a
 * person holds reaches Admin.
 * A product that cannot be asked is said by name, never read as "holds nothing": `not_connected` (no feed
 * secret, or Admin switched off there), `too_old` (no such door), `no_answer` (down, slow or unreadable),
 * `no_account` (Admin knows no account of theirs there).
 */

const TIMEOUT_MS = 15_000;

export type NotRead = "not_installed" | "not_connected" | "too_old" | "no_answer" | "no_account";
export type Held = { app: HandOverProduct } & ({ answer: HoldingsAnswer } | { notRead: NotRead });
export type Moved =
  | { app: HandOverProduct; moved: HandOverAnswer["moved"] }
  | { app: HandOverProduct; notMoved: NotRead | "unknown_receiver" | "receiver_has_no_account" };

type Peer = { origin: string | undefined; secret: string | null };
const peerOf = (app: HandOverProduct): Peer => ({ origin: productOrigin(app), secret: feedSecretFor(app) });

/** Null status: it could not be reached. */
async function ask<Ask, Answer>(app: HandOverProduct, peer: { origin: string; secret: string }, message: SuiteMessage<Ask, Answer>, data: Ask): Promise<{ status: number; json: unknown } | null> {
  try {
    const response = await askProduct({ app, ...peer }, message, data, TIMEOUT_MS);
    return { status: response.status, json: await response.json().catch(() => null) };
  } catch {
    return null;
  }
}

function refusal(reply: { status: number; json: unknown } | null): NotRead | "unknown_person" | "unknown_receiver" | null {
  if (!reply) return "no_answer";
  if (reply.status === 200) return null;
  const error = (reply.json as { error?: unknown } | null)?.error;
  if (reply.status === 404) return error === "not_configured" ? "not_connected" : error === "unknown_person" ? "unknown_person" : "too_old";
  return error === "unknown_receiver" ? "unknown_receiver" : "no_answer";
}

export async function readHoldings(app: HandOverProduct, person: string | null, peer: Peer = peerOf(app)): Promise<Held> {
  if (!peer.origin) return { app, notRead: "not_installed" };
  if (!peer.secret) return { app, notRead: "not_connected" };
  if (!person) return { app, notRead: "no_account" };
  const reply = await ask(app, { origin: peer.origin, secret: peer.secret }, holdingsRead, { person });
  const refused = refusal(reply);
  if (refused === "unknown_person") return { app, notRead: "no_account" };
  if (refused) return { app, notRead: refused === "unknown_receiver" ? "no_answer" : refused };
  const answer = holdingsAnswerSchema.safeParse(reply!.json);
  return answer.success && answer.data.app === app ? { app, answer: answer.data } : { app, notRead: "no_answer" };
}

export async function askHandOver(app: HandOverProduct, input: { person: string | null; to: string | null; by: string | null }, peer: Peer = peerOf(app)): Promise<Moved> {
  if (!peer.origin) return { app, notMoved: "not_installed" };
  if (!peer.secret) return { app, notMoved: "not_connected" };
  if (!input.person) return { app, notMoved: "no_account" };
  if (!input.to) return { app, notMoved: "receiver_has_no_account" };
  const reply = await ask(app, { origin: peer.origin, secret: peer.secret }, holdingsMove, { person: input.person, to: input.to, by: input.by });
  const refused = refusal(reply);
  if (refused) return { app, notMoved: refused === "unknown_person" ? "no_account" : refused };
  const answer = handOverAnswerSchema.safeParse(reply!.json);
  return answer.success && answer.data.app === app ? { app, moved: answer.data.moved } : { app, notMoved: "no_answer" };
}

/** An `unlinked:` row is nobody's id there. */
export async function accountsOf(db: DbOrTx, identityId: string): Promise<Partial<Record<HandOverProduct, string>>> {
  const rows = await db.select({ app: appIdentities.app, id: appIdentities.externalUserId }).from(appIdentities).where(eq(appIdentities.identityId, identityId));
  const out: Partial<Record<HandOverProduct, string>> = {};
  for (const row of rows) {
    if ((HAND_OVER_PRODUCTS as readonly string[]).includes(row.app) && !row.id.startsWith("unlinked:")) out[row.app as HandOverProduct] = row.id;
  }
  return out;
}

export interface Receiver {
  identityId: string;
  name: string;
  apps: HandOverProduct[];
}

/** Active people, not agents, never the leaver. */
export async function receivers(db: DbOrTx, leaverId: string): Promise<Receiver[]> {
  const rows = await db
    .select({ identityId: identities.id, name: identities.name, email: identities.email, app: appIdentities.app, external: appIdentities.externalUserId })
    .from(identities)
    .innerJoin(appIdentities, eq(appIdentities.identityId, identities.id))
    .innerJoin(appGrants, and(eq(appGrants.identityId, identities.id), eq(appGrants.app, appIdentities.app), isNull(appGrants.revokedAt)))
    .where(and(eq(identities.status, "active"), eq(identities.kind, "person"), sql`${identities.id} <> ${leaverId}`));
  const byId = new Map<string, Receiver>();
  for (const row of rows) {
    if (!(HAND_OVER_PRODUCTS as readonly string[]).includes(row.app) || row.external.startsWith("unlinked:")) continue;
    let at = byId.get(row.identityId);
    if (!at) byId.set(row.identityId, (at = { identityId: row.identityId, name: row.name ?? row.email, apps: [] }));
    at.apps.push(row.app as HandOverProduct);
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The caller has checked that they are an Owner. */
export async function holdingsLook(db: DbOrTx, identityId: string): Promise<Held[]> {
  const accounts = await accountsOf(db, identityId);
  return Promise.all(HAND_OVER_PRODUCTS.map((app) => readHoldings(app, accounts[app] ?? null)));
}

/**
 * One product failing stops no other, and asking again moves only what is still theirs. The audit row keeps
 * who, to whom and how many.
 */
export async function handOverWork(db: DbOrTx, input: { identityId: string; to: Partial<Record<HandOverProduct, string>>; actorIdentityId: string }): Promise<Moved[]> {
  const apps = HAND_OVER_PRODUCTS.filter((app) => input.to[app]);
  const [from, by, takers] = await Promise.all([
    accountsOf(db, input.identityId),
    accountsOf(db, input.actorIdentityId),
    receivers(db, input.identityId),
  ]);
  const results = await Promise.all(
    apps.map(async (app): Promise<Moved> => {
      // Only somebody the page could offer: active, with access to this product now.
      const taker = takers.find((t) => t.identityId === input.to[app] && t.apps.includes(app));
      if (!taker) return { app, notMoved: "receiver_has_no_account" };
      const to = (await accountsOf(db, taker.identityId))[app] ?? null;
      return askHandOver(app, { person: from[app] ?? null, to, by: by[app] ?? null });
    }),
  );
  for (const result of results) {
    if (!("moved" in result)) continue;
    await writeAudit(db, {
      actorIdentityId: input.actorIdentityId,
      action: "identity.work_handed_over",
      entityType: "identity",
      entityId: input.identityId,
      after: { app: result.app, toIdentityId: input.to[result.app], moved: result.moved },
    });
  }
  return results;
}
