import { createHash } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { requireUiApproval } from "@/lib/access/capabilities";
import { recordPortalSwitch } from "@/lib/audit/switches";
import { DomainError } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, rows, type Tx } from "@/lib/db/tx";
import { workspaceName } from "@/lib/in-admin";
import { objectStore } from "@/lib/storage";
import { clampAccent, MAX_LOGO_BYTES, parseHex, sniffImage } from "./brand";
import { hasControl, PORTAL_WORD_LIMITS, type PortalWordsSetting } from "../words";

/**
 * All of it is an admin's, in the app, recently signed in; never a machine channel's.
 * - OFF until an admin turns it on. Turning it off ends every portal session and spends every sign-in
 * link; turning it on again brings none back.
 * - Turning passwords off deletes every client password.
 */
export interface PortalSettings {
  enabled: boolean;
  passwordAllowed: boolean;
  displayName: string | null;
  /** Already clamped into the den register. */
  accent: string | null;
  logo: { sha256: string; type: string } | null;
  /** Empty: the portal's own words (lib/portal/words.ts). */
  words: PortalWordsSetting;
  /** Public forms and views wear this branding instead of the product's. */
  publicBrand: boolean;
}

const OFF: PortalSettings = { enabled: false, passwordAllowed: false, displayName: null, accent: null, logo: null, words: {}, publicBrand: false };
const invalid = (m: string, details?: Record<string, unknown>) => new DomainError("validation", m, details);

/**
 * `lock` reads them under a share lock, for a write that issues a credential on the strength of them: a
 * switch-off then waits for that write and its purge sees it, or the read waits and sees the switch-off.
 * Taken before any other lock.
 */
export async function portalSettings(tx: Tx, workspaceId: Id, opts: { lock?: boolean } = {}): Promise<PortalSettings> {
  const r = await one<Record<string, unknown>>(tx, sql`SELECT * FROM portal_settings WHERE workspace_id = ${workspaceId} ${opts.lock ? sql`FOR SHARE` : sql``}`);
  if (!r) return OFF;
  return {
    enabled: r.enabled as boolean, passwordAllowed: r.password_allowed as boolean,
    displayName: (r.display_name as string | null) ?? null, accent: (r.accent as string | null) ?? null,
    logo: r.logo_sha256 ? { sha256: r.logo_sha256 as string, type: r.logo_type as string } : null,
    words: (r.words as PortalWordsSetting | null) ?? {}, publicBrand: r.public_brand === true,
  };
}

/** Every outside reader checks it, emailed approval links included. */
export async function portalOpen(tx: Tx, workspaceId: Id): Promise<boolean> {
  return (await portalSettings(tx, workspaceId)).enabled;
}

/** Its display name, else the workspace's name (the company's, from Admin, while connected). */
export async function portalFirmName(tx: Tx, workspaceId: Id, settings?: PortalSettings): Promise<string> {
  const s = settings ?? (await portalSettings(tx, workspaceId));
  if (s.displayName) return s.displayName;
  const stored = (await one<{ name: string }>(tx, sql`SELECT name FROM workspace WHERE id = ${workspaceId}`))?.name ?? "";
  return stored ? workspaceName(stored) : "";
}

async function upsert(tx: Tx, actor: Actor, set: Record<string, SQL>): Promise<void> {
  const ws = actor.principal.workspaceId;
  const cols = Object.keys(set);
  await tx.execute(sql`
    INSERT INTO portal_settings (workspace_id, updated_by, updated_at, ${sql.join(cols.map((c) => sql.identifier(c)), sql`, `)})
    VALUES (${ws}, ${actor.principal.id}, now(), ${sql.join(cols.map((c) => set[c]!), sql`, `)})
    ON CONFLICT (workspace_id) DO UPDATE SET updated_by = EXCLUDED.updated_by, updated_at = now(),
      ${sql.join(cols.map((c) => sql`${sql.identifier(c)} = EXCLUDED.${sql.identifier(c)}`), sql`, `)}`);
}

export async function setPortalEnabled(tx: Tx, actor: Actor, enabled: boolean): Promise<{ endedSessions: number }> {
  requireUiApproval(actor);
  const ws = actor.principal.workspaceId;
  const was = (await one<{ enabled: boolean }>(tx, sql`SELECT enabled FROM portal_settings WHERE workspace_id = ${ws} FOR UPDATE`))?.enabled ?? false;
  await upsert(tx, actor, { enabled: sql`${enabled}` });
  if (enabled) {
    await recordPortalSwitch(tx, actor, { was, enabled });
    return { endedSessions: 0 };
  }
  const ended = await rows(tx, sql`DELETE FROM portal_session WHERE workspace_id = ${ws} RETURNING 1`);
  await recordPortalSwitch(tx, actor, { was, enabled, endedSessions: ended.length });
  await tx.execute(sql`UPDATE portal_magic_link SET used_at = now() WHERE workspace_id = ${ws} AND used_at IS NULL`);
  // Emailed approval links die with it; turning the portal on brings none back.
  await tx.execute(sql`
    UPDATE approval_link l SET revoked_at = now() FROM approval a
    WHERE a.id = l.approval_id AND a.workspace_id = ${ws} AND l.used_at IS NULL AND l.revoked_at IS NULL`);
  return { endedSessions: ended.length };
}

export async function setPortalPasswordAllowed(tx: Tx, actor: Actor, allowed: boolean): Promise<{ removed: number }> {
  requireUiApproval(actor);
  await upsert(tx, actor, { password_allowed: sql`${allowed}` });
  if (allowed) return { removed: 0 };
  const removed = await rows(tx, sql`
    DELETE FROM portal_password WHERE principal_id IN (
      SELECT id FROM principal WHERE workspace_id = ${actor.principal.workspaceId} AND kind = 'client')
    RETURNING 1`);
  return { removed: removed.length };
}

/** An accent outside the den register is clamped into it. */
export async function setPortalBranding(tx: Tx, actor: Actor, input: { displayName?: string | null; accent?: string | null }): Promise<PortalSettings> {
  requireUiApproval(actor);
  const set: Record<string, SQL> = {};
  if (input.displayName !== undefined) {
    const n = input.displayName?.trim() || null;
    // One line: it is a mail subject too.
    // eslint-disable-next-line no-control-regex
    if (n && (n.length > 120 || /[\u0000-\u001f\u007f]/.test(n))) throw invalid("The portal's name is one line of up to 120 characters.", { field: "displayName" });
    set.display_name = sql`${n}`;
  }
  if (input.accent !== undefined) {
    let a: string | null = null;
    if (input.accent) {
      const hex = parseHex(input.accent);
      if (!hex) throw invalid("The accent is a colour like #3E7A99.", { field: "accent" });
      a = clampAccent(hex);
    }
    set.accent = sql`${a}`;
  }
  if (Object.keys(set).length) await upsert(tx, actor, set);
  return portalSettings(tx, actor.principal.workspaceId);
}

/** A blank word goes back to the portal's own. Plain text: the emails escape it. */
export async function setPortalWords(tx: Tx, actor: Actor, input: PortalWordsSetting): Promise<PortalSettings> {
  requireUiApproval(actor);
  const words: PortalWordsSetting = {};
  for (const k of ["portal", "invite", "signoff"] as const) {
    const v = (input[k] ?? "").replace(/\r\n?/g, "\n").trim();
    if (!v) continue;
    const lines = k !== "portal";
    if (v.length > PORTAL_WORD_LIMITS[k] || hasControl(v, lines))
      throw invalid(lines ? `That paragraph can be up to ${PORTAL_WORD_LIMITS[k]} characters of plain text.` : `The portal's name is one line of up to ${PORTAL_WORD_LIMITS[k]} characters.`, { field: k });
    words[k] = v;
  }
  await upsert(tx, actor, { words: Object.keys(words).length ? sql`${JSON.stringify(words)}::jsonb` : sql`NULL` });
  return portalSettings(tx, actor.principal.workspaceId);
}

/** Off until an admin turns it on. */
export async function setPortalPublicBrand(tx: Tx, actor: Actor, on: boolean): Promise<PortalSettings> {
  requireUiApproval(actor);
  await upsert(tx, actor, { public_brand: sql`${on}` });
  return portalSettings(tx, actor.principal.workspaceId);
}

/**
 * Up to 512 KB, judged by its bytes. Stored once per content hash and served, public and immutable, from
 * /portal/login/logo. Null removes it.
 */
export async function setPortalLogo(tx: Tx, actor: Actor, bytes: Uint8Array | null): Promise<PortalSettings> {
  requireUiApproval(actor);
  if (!bytes) {
    await upsert(tx, actor, { logo_sha256: sql`NULL`, logo_type: sql`NULL` });
    return portalSettings(tx, actor.principal.workspaceId);
  }
  if (!bytes.byteLength || bytes.byteLength > MAX_LOGO_BYTES) throw invalid("A logo can be up to 512 KB.", { field: "logo" });
  const type = sniffImage(bytes);
  if (!type) throw invalid("A logo is a PNG, JPEG or WebP image.", { field: "logo" });
  const sha = createHash("sha256").update(bytes).digest("hex");
  await objectStore().put(logoKey(sha), Buffer.from(bytes));
  await upsert(tx, actor, { logo_sha256: sql`${sha}`, logo_type: sql`${type}` });
  return portalSettings(tx, actor.principal.workspaceId);
}

const logoKey = (sha: string) => `portal/logo/${sha}`;

/** For the public route: only one some workspace currently uses. */
export async function portalLogo(tx: Tx, sha256: string): Promise<{ bytes: Buffer; type: string } | null> {
  if (!/^[0-9a-f]{64}$/.test(sha256)) return null;
  const r = await one<{ type: string }>(tx, sql`SELECT logo_type AS type FROM portal_settings WHERE logo_sha256 = ${sha256} LIMIT 1`);
  if (!r) return null;
  return { bytes: await objectStore().get(logoKey(sha256)), type: r.type };
}
