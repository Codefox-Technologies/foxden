import { sql } from "drizzle-orm";
import { newToken, sha256Hex } from "@codefox/shared/auth/tokens.ts";
import type { Id } from "@/lib/core/types";
import { one, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { clientPrincipalsByEmail, type ClientByEmail } from "@/lib/principals/by-email";
import { normalizeAddress } from "@/lib/principals/mailbox";
import type { PortalOrigin } from "./request";
import { createPortalSession } from "./session";
import { portalSettings } from "./settings";

/**
 * Single use, sha256 at rest, 15 minutes, confirmed by a POST (a link scanner's GET never spends it),
 * never bound to the requesting browser.
 * Keyed by ADDRESS, which may be a contact at several accounts: the landing page then asks which, and the
 * confirm must name one of exactly those. Only CLIENT identities are ever candidates: a staff principal at
 * the same address is invisible.
 * A link answers only on the portal origin it was built for, and only while the portal is on.
 */
export const PORTAL_LINK_TTL_MS = 15 * 60 * 1000;
export const INVITE_LINK_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Made as they press, for the browser they press in (lib/portal/client-door.ts). */
export const DOOR_LINK_TTL_MS = 2 * 60 * 1000;
export const MAX_LINKS_PER_HOUR = 5;
const PREFIX = "plk_";

export interface LinkAccount { principalId: Id; accountName: string }

const live = (c: ClientByEmail) => c.active && !c.accountArchived;

export async function issuePortalLink(
  tx: Tx, input: { workspaceId: Id; email: string; kind: "sign_in" | "invite" | "door"; hostId: Id | null },
): Promise<string> {
  const token = `${PREFIX}${newToken()}`;
  const ttl = { invite: INVITE_LINK_TTL_MS, sign_in: PORTAL_LINK_TTL_MS, door: DOOR_LINK_TTL_MS }[input.kind];
  await tx.execute(sql`
    INSERT INTO portal_magic_link (id, workspace_id, email, kind, host_id, expires_at)
    VALUES (${sha256Hex(token)}, ${input.workspaceId}, ${input.email}, ${input.kind}, ${input.hostId},
            ${new Date(Date.now() + ttl).toISOString()}::timestamptz)`);
  return token;
}

export const portalLinkUrl = (origin: PortalOrigin, token: string, next?: string | null) =>
  `${origin.origin}/portal/login/magic?token=${encodeURIComponent(token)}${next ? `&next=${encodeURIComponent(next)}` : ""}`;

/**
 * Null when the address has no live client identity. The caller answers the same either way (no account
 * enumeration). At most 5 an hour per address, counted in the database.
 */
export async function requestPortalLink(emailRaw: string, origin: PortalOrigin): Promise<{ token: string } | null> {
  // Matched exactly against the address an admin stored, never another spelling of it.
  const email = normalizeAddress(emailRaw);
  if (!email) return null;
  return withCommandTx(async (tx) => {
    if (!(await portalSettings(tx, origin.workspaceId, { lock: true })).enabled) return null;
    if (!(await clientPrincipalsByEmail(tx, origin.workspaceId, email)).some(live)) return null;
    // One request per address at a time: a burst read "under the cap" in parallel and all sent.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`sechura_portal_link:${origin.workspaceId}:${email}`}, 0))`);
    const recent = await one<{ n: number }>(tx, sql`
      SELECT count(*)::int AS n FROM portal_magic_link
      WHERE workspace_id = ${origin.workspaceId} AND email = ${email} AND kind = 'sign_in' AND created_at > now() - interval '1 hour'`);
    if ((recent?.n ?? 0) >= MAX_LINKS_PER_HOUR) return null;
    return { token: await issuePortalLink(tx, { workspaceId: origin.workspaceId, email, kind: "sign_in", hostId: origin.hostId }) };
  });
}

async function liveLink(tx: Tx, token: string, origin: PortalOrigin, lock: boolean): Promise<{ id: string; email: string } | null> {
  if (!token.startsWith(PREFIX)) return null;
  // The switch is read (and, to spend, share-locked) before the link's row is locked, in the switch-off's
  // own order.
  if (!(await portalSettings(tx, origin.workspaceId, { lock })).enabled) return null;
  const row = await one<{ id: string; email: string; workspace_id: Id; host_id: Id | null }>(tx, sql`
    SELECT id, email, workspace_id, host_id FROM portal_magic_link
    WHERE id = ${sha256Hex(token)} AND used_at IS NULL AND expires_at > now() ${lock ? sql`FOR UPDATE` : sql``}`);
  if (!row || row.workspace_id !== origin.workspaceId || (row.host_id ?? null) !== origin.hostId) return null;
  return { id: row.id, email: row.email };
}

/** Without spending it. */
export async function peekPortalLink(token: string, origin: PortalOrigin): Promise<{ email: string; accounts: LinkAccount[] } | null> {
  return withReadSnapshot(async (tx) => {
    const link = await liveLink(tx, token, origin, false);
    if (!link) return null;
    const accounts = (await clientPrincipalsByEmail(tx, origin.workspaceId, link.email)).filter(live)
      .map((c) => ({ principalId: c.id, accountName: c.accountName }));
    return accounts.length ? { email: link.email, accounts } : null;
  });
}

export type ConsumeResult =
  | { ok: true; principalId: Id; session: { token: string; expiresAt: Date } }
  | { ok: false; reason: "expired" | "choose" };

/**
 * Exactly once (the row lock, then `used_at`), with the session opened in the same transaction. A missing
 * or foreign `choice` spends nothing and asks again.
 */
export async function consumePortalLink(
  token: string, origin: PortalOrigin, choice: string | null, meta: { ip?: string; userAgent?: string } = {},
): Promise<ConsumeResult> {
  return withCommandTx(async (tx) => {
    const link = await liveLink(tx, token, origin, true);
    if (!link) return { ok: false, reason: "expired" };
    const candidates = (await clientPrincipalsByEmail(tx, origin.workspaceId, link.email)).filter(live);
    if (!candidates.length) return { ok: false, reason: "expired" };
    const picked = choice ? candidates.find((c) => c.id === choice) : candidates.length === 1 ? candidates[0] : undefined;
    if (!picked) return { ok: false, reason: "choose" };
    await tx.execute(sql`UPDATE portal_magic_link SET used_at = now() WHERE id = ${link.id}`);
    const session = await createPortalSession(tx, { principalId: picked.id, method: "magic_link", hostId: origin.hostId, ...meta });
    return { ok: true, principalId: picked.id, session };
  });
}
