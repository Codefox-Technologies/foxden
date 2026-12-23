import { createHash, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { hashPassword } from "@codefox/shared/auth/password.ts";
import { createSecretbox } from "@codefox/shared/crypto/secretbox.ts";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, readableBoardByKey } from "@/lib/access/boards";
import { requireUiApproval, requireUiRecentAuth } from "@/lib/access/capabilities";
import { env } from "@/lib/config/env";
import { loadTypeDefs } from "@/lib/core/defs";
import { DomainError, notFound } from "@/lib/core/errors";
import type { BoardRow, Id } from "@/lib/core/types";
import { listViews } from "@/lib/core/views/commands";
import type { BoardView } from "@/lib/core/views/types";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { recordSecurityEvent } from "@/lib/audit/security";
import { definitionProblem, embedOrigin, maySharePublicly, publicDisclosures } from "./policy";
import { definitionHashSql, linkState, loadLinkRow, type LinkState } from "./scope";

/**
 * Off workspace-wide until an admin (in the app, recently signed in) turns it on; turning it off revokes
 * every live link for good.
 * - Only the board's owner, or an admin on a board that isn't private, shares a view, and only a SHARED
 * table or kanban whose filter, sort and grouping read the record's own plain values.
 * - 30 days unless chosen; no expiry for admins only.
 * - The token is stored hashed for lookup and sealed for the sharer to copy.
 * - The link pins the view definition it was confirmed with: a later change pauses it until a sharer
 * confirms the new one.
 */

export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const DEFAULT_EXPIRY_DAYS = 30;
export const MAX_EXPIRY_DAYS = 366;

const box = createSecretbox({ secret: () => env().APP_SECRET, salt: "work.public_link.v1" });
export const hashToken = (t: string): Buffer => createHash("sha256").update(t, "utf8").digest();

const textArray = (xs: string[]) => (xs.length ? sql`ARRAY[${sql.join(xs.map((x) => sql`${x}`), sql`, `)}]::text[]` : sql`'{}'::text[]`);
const invalid = (m: string) => new DomainError("validation", m);
const forbidden = (m: string) => new DomainError("forbidden", m);

export async function publicLinksEnabled(tx: Tx, workspaceId: Id): Promise<boolean> {
  return (await one<{ on: boolean }>(tx, sql`SELECT public_links_enabled AS on FROM workspace WHERE id = ${workspaceId}`))?.on ?? false;
}

/** Off revokes every live link. */
export async function setPublicLinksEnabled(tx: Tx, actor: Actor, enabled: boolean): Promise<{ revoked: number }> {
  requireUiApproval(actor);
  const ws = actor.principal.workspaceId;
  await tx.execute(sql`UPDATE workspace SET public_links_enabled = ${enabled} WHERE id = ${ws}`);
  if (enabled) {
    await recordSecurityEvent(tx, { kind: "public_links.enabled", actor });
    return { revoked: 0 };
  }
  const r = await rows<{ id: Id }>(tx, sql`
    UPDATE public_link SET revoked_at = now(), revoked_by = ${actor.principal.id}
    WHERE workspace_id = ${ws} AND revoked_at IS NULL RETURNING id`);
  await recordSecurityEvent(tx, { kind: "public_links.disabled", actor, detail: { revoked: r.length } });
  return { revoked: r.length };
}

export interface LinkOptions {
  /** YYYY-MM-DD (works through that day, UTC), or null for no expiry (admins only). Omitted: 30 days. */
  expiresOn?: string | null;
  /** A new password (8–200 characters); null removes it; omitted keeps it. */
  password?: string | null;
  allowSearch?: boolean;
  allowCsv?: boolean;
  embedAny?: boolean;
  /** https origins. Empty: no embedding. */
  embedOrigins?: string[];
}

export interface ShareLink {
  id: Id;
  /** Only ever returned to someone who may share this view. */
  path: string;
  state: LinkState;
  expiresAt: string | null;
  hasPassword: boolean;
  allowSearch: boolean;
  allowCsv: boolean;
  embedAny: boolean;
  embedOrigins: string[];
  createdBy: string;
  createdAt: string;
  lastAccessAt: string | null;
  accesses: number;
  /**
   * When the link was last confirmed. A save naming another link or version is refused, so a stale dialog
   * never undoes a newer password.
   */
  version: string;
}

export interface ShareState {
  defaultExpiryDays: number;
  /** A save confirms exactly this definition: if the view changed in between, it is refused. */
  definitionHash: string;
  enabled: boolean;
  canShare: boolean;
  isAdmin: boolean;
  /** In words; null when it can be shared. */
  problem: string | null;
  /** Hidden sort/group order, people's names. */
  disclosures: string[];
  link: ShareLink | null;
}

const iso = (v: unknown) => toDate(v)?.toISOString() ?? null;

async function sharedView(tx: Tx, actor: Actor, boardKey: string, viewKey: string): Promise<{ board: BoardRow; view: BoardView }> {
  const scope = await loadAccessScope(tx, actor);
  const board = readableBoardByKey(scope, boardKey);
  if (!board) throw notFound("board");
  const view = (await listViews(tx, actor, board.key)).find((v) => v.key === viewKey && !v.personal && v.id);
  if (!view) throw notFound("view");
  return { board, view };
}

async function shareLinkOf(tx: Tx, linkId: Id): Promise<ShareLink> {
  const link = (await loadLinkRow(tx, { id: linkId }))!;
  const { state } = await linkState(tx, link);
  const by = await one<{ name: string }>(tx, sql`SELECT name FROM principal WHERE id = ${link.created_by}`);
  const acc = await one<{ last: unknown; n: number }>(tx, sql`
    SELECT max(at) AS last, count(*)::int AS n FROM public_link_access WHERE link_id = ${linkId}`);
  const version = (await one<{ v: string }>(tx, sql`SELECT confirmed_at::text AS v FROM public_link WHERE id = ${linkId}`))!.v;
  return {
    id: link.id, path: `/p/${box.decryptSecret(link.token_box)}`, state,
    expiresAt: iso(link.expires_at), hasPassword: !!link.password_hash, allowSearch: link.allow_search,
    allowCsv: link.allow_csv, embedAny: link.embed_any, embedOrigins: link.embed_origins, createdBy: by?.name ?? "Someone", createdAt: iso(link.created_at)!,
    lastAccessAt: iso(acc?.last), accesses: acc?.n ?? 0, version,
  };
}

/** Readers of the board only (not_found otherwise); the link itself only to sharers. */
export async function shareState(tx: Tx, actor: Actor, input: { board: string; view: string }): Promise<ShareState> {
  const { board, view } = await sharedView(tx, actor, input.board, input.view);
  const enabled = await publicLinksEnabled(tx, actor.principal.workspaceId);
  const defaultExpiryDays = (await one<{ days: number }>(tx, sql`SELECT link_expiry_days AS days FROM workspace WHERE id = ${actor.principal.workspaceId}`))?.days ?? DEFAULT_EXPIRY_DAYS;
  const canShare = maySharePublicly(actor, board);
  const isAdmin = actor.principal.kind === "member" && actor.principal.role === "admin";
  const defs = await loadTypeDefs(tx, board.objectTypeId);
  const problem = definitionProblem(defs, view.kind, view.definition);
  const disclosures = problem ? [] : publicDisclosures(defs, view.kind, view.definition);
  // The same row `view` was read from (one snapshot), so the hash is of the definition judged above.
  const definitionHash = (await one<{ h: string }>(tx, sql`SELECT ${definitionHashSql("v")} AS h FROM board_view v WHERE v.id = ${view.id}`))!.h;
  if (!canShare) return { definitionHash, defaultExpiryDays, enabled, canShare, isAdmin, problem, disclosures, link: null };
  const live = await one<{ id: Id }>(tx, sql`SELECT id FROM public_link WHERE view_id = ${view.id} AND revoked_at IS NULL`);
  return { definitionHash, defaultExpiryDays, enabled, canShare, isAdmin, problem, disclosures, link: live ? await shareLinkOf(tx, live.id) : null };
}

/** `days` is the workspace's default life for a new link. */
function expiryOf(actor: Actor, raw: string | null | undefined, now: Date, days = DEFAULT_EXPIRY_DAYS): Date | null {
  if (raw === undefined) return new Date(now.getTime() + days * 86_400_000);
  if (raw === null) {
    if (actor.principal.role !== "admin") throw forbidden("Only a manager can make a link that never expires.");
    return null;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(Date.parse(`${raw}T23:59:59Z`))) throw invalid("Pick an expiry date.");
  const at = new Date(`${raw}T23:59:59Z`);
  if (!at.toISOString().startsWith(raw)) throw invalid("Pick a valid expiry date.");
  if (at <= now) throw invalid("The expiry date has to be in the future.");
  if (at.getTime() - now.getTime() > MAX_EXPIRY_DAYS * 86_400_000 && actor.principal.role !== "admin")
    throw invalid("A link can last up to a year. Only a manager can make a longer or open-ended one.");
  return at;
}

function originsOf(raw: string[] | undefined): string[] {
  const out: string[] = [];
  for (const o of raw ?? []) {
    if (!o.trim()) continue;
    const c = embedOrigin(o);
    if (!c) throw invalid(`"${o.slice(0, 100)}" isn't a site address like https://example.com.`);
    if (!out.includes(c)) out.push(c);
  }
  if (out.length > 10) throw invalid("A link can be embedded on up to 10 sites.");
  return out;
}

async function passwordHashOf(raw: string | null | undefined): Promise<string | null | undefined> {
  if (raw === undefined || raw === null) return raw;
  if (raw.length < 8 || raw.length > 200) throw invalid("A link password needs 8 to 200 characters.");
  return hashPassword(raw);
}

/**
 * Otherwise saving any option would confirm whatever the view had become since the dialog opened, in the
 * saver's name.
 */
async function lockSeenDefinition(tx: Tx, view: BoardView, seen: string): Promise<void> {
  const cur = await one<{ h: string }>(tx, sql`SELECT ${definitionHashSql("v")} AS h FROM board_view v WHERE v.id = ${view.id} FOR UPDATE`);
  if (!cur || cur.h !== seen)
    throw new DomainError("version_conflict", "This view changed since you opened this. Close the dialog, check the view, then share it again.");
}

async function assertMayShare(tx: Tx, actor: Actor, board: BoardRow, view: BoardView): Promise<void> {
  requireUiRecentAuth(actor);
  // Under a share lock on the workspace row: a switch-off then waits for this save and its revoking
  // statement sees the link, or this read waits and sees the switch-off.
  const on = (await one<{ on: boolean }>(tx, sql`SELECT public_links_enabled AS on FROM workspace WHERE id = ${actor.principal.workspaceId} FOR SHARE`))?.on ?? false;
  if (!on) throw forbidden("Public links are turned off for this workspace. A manager can turn them on in Settings.");
  if (!maySharePublicly(actor, board))
    throw forbidden(board.visibility === "private" ? "Only this board's owner can share its views publicly." : "Only the board's owner or a manager can share its views publicly.");
  const problem = definitionProblem(await loadTypeDefs(tx, board.objectTypeId), view.kind, view.definition);
  if (problem) throw invalid(problem);
}

/** Replaces a live one. Returns the new link, with its path. */
export async function createPublicLink(tx: Tx, actor: Actor, input: { board: string; view: string; definitionHash: string } & LinkOptions, now = new Date()): Promise<ShareLink> {
  const { board, view } = await sharedView(tx, actor, input.board, input.view);
  await assertMayShare(tx, actor, board, view);
  await lockSeenDefinition(tx, view, input.definitionHash);
  const days = (await one<{ d: number }>(tx, sql`SELECT link_expiry_days AS d FROM workspace WHERE id = ${actor.principal.workspaceId}`))?.d;
  const expiresAt = expiryOf(actor, input.expiresOn, now, days);
  const embed = input.embedAny ? [] : originsOf(input.embedOrigins);
  const password = await passwordHashOf(input.password);
  if (password && (embed.length || input.embedAny)) throw invalid("A link with a password can't be embedded: the framed page couldn't stay unlocked.");
  await tx.execute(sql`UPDATE public_link SET revoked_at = now(), revoked_by = ${actor.principal.id} WHERE view_id = ${view.id} AND revoked_at IS NULL`);
  const token = randomBytes(32).toString("base64url");
  const id = newId();
  await tx.execute(sql`
    INSERT INTO public_link (id, workspace_id, board_id, view_id, token_hash, token_box, created_by, created_at, expires_at,
                             password_hash, allow_search, allow_csv, embed_any, embed_origins, definition_hash, confirmed_by, confirmed_at)
    SELECT ${id}, ${actor.principal.workspaceId}, ${board.id}, v.id, ${hashToken(token)}, ${box.encryptSecret(token)}, ${actor.principal.id},
           ${now.toISOString()}::timestamptz, ${expiresAt ? expiresAt.toISOString() : null}::timestamptz, ${password ?? null},
           ${input.allowSearch ?? false}, ${input.allowCsv ?? false}, ${input.embedAny ?? false}, ${textArray(embed)}, ${definitionHashSql("v")}, ${actor.principal.id}, now()
    FROM board_view v WHERE v.id = ${view.id}`);
  return shareLinkOf(tx, id);
}

/**
 * Also confirms the view the sharer saw (a paused link resumes). A changed or removed password ends every
 * visitor's unlock. `linkId` and `linkVersion` refuse a save when that link has since changed or been
 * replaced.
 */
export async function updatePublicLink(tx: Tx, actor: Actor, input: { board: string; view: string; definitionHash: string; linkId?: Id; linkVersion?: string } & LinkOptions, now = new Date()): Promise<ShareLink> {
  const { board, view } = await sharedView(tx, actor, input.board, input.view);
  await assertMayShare(tx, actor, board, view);
  await lockSeenDefinition(tx, view, input.definitionHash);
  const cur = await one<{ id: Id; password_hash: string | null; embed_any: boolean; embed_origins: string[]; expires_at: unknown; created_at: unknown; version: string }>(tx, sql`
    SELECT id, password_hash, embed_any, embed_origins, expires_at, created_at, confirmed_at::text AS version FROM public_link WHERE view_id = ${view.id} AND revoked_at IS NULL FOR UPDATE`);
  if (!cur) throw notFound("link");
  if ((input.linkId !== undefined && input.linkId !== cur.id) || (input.linkVersion !== undefined && input.linkVersion !== cur.version))
    throw new DomainError("version_conflict", "This link changed since you opened this. Close the dialog and open it again to see it as it is now.");
  const expiresAt = input.expiresOn === undefined ? toDate(cur.expires_at) : expiryOf(actor, input.expiresOn, now);
  if (!expiresAt && actor.principal.role !== "admin") throw forbidden("Only a manager can keep a link that never expires. Pick an expiry date.");
  if (expiresAt && expiresAt <= now) throw invalid("The expiry date has to be in the future.");
  const any = input.embedAny ?? cur.embed_any;
  const embed = any ? [] : input.embedOrigins === undefined ? cur.embed_origins : originsOf(input.embedOrigins);
  const password = await passwordHashOf(input.password);
  const nextPassword = password === undefined ? cur.password_hash : password;
  if (nextPassword && (embed.length || any)) throw invalid("A link with a password can't be embedded: the framed page couldn't stay unlocked.");
  await tx.execute(sql`
    UPDATE public_link l SET
      expires_at = ${expiresAt ? expiresAt.toISOString() : null}::timestamptz,
      password_hash = ${nextPassword},
      password_version = l.password_version + ${password === undefined ? 0 : 1},
      failed_attempts = ${password === undefined ? sql`l.failed_attempts` : sql`0`},
      locked_until = ${password === undefined ? sql`l.locked_until` : sql`NULL`},
      allow_search = ${input.allowSearch ?? sql`l.allow_search`},
      allow_csv = ${input.allowCsv ?? sql`l.allow_csv`},
      embed_any = ${any}, embed_origins = ${textArray(embed)},
      definition_hash = (SELECT ${definitionHashSql("v")} FROM board_view v WHERE v.id = l.view_id),
      confirmed_by = ${actor.principal.id}, confirmed_at = now()
    WHERE l.id = ${cur.id}`);
  return shareLinkOf(tx, cur.id);
}

/**
 * A sharer of its board, or any admin: one who can't read a private board revokes by id, never seeing its
 * name.
 */
export async function revokePublicLink(tx: Tx, actor: Actor, input: { linkId: Id }): Promise<void> {
  if (actor.channel !== "ui" || actor.principal.kind !== "member" || actor.principal.deactivatedAt) throw forbidden("That can only be done from the app.");
  const link = await one<{ id: Id; board_id: Id }>(tx, sql`
    SELECT id, board_id FROM public_link WHERE id = ${input.linkId}::uuid AND workspace_id = ${actor.principal.workspaceId} AND revoked_at IS NULL FOR UPDATE`);
  const board = link ? (await loadAccessScope(tx, actor)).boards.get(link.board_id) : undefined;
  if (!link || !board || !(actor.principal.role === "admin" || maySharePublicly(actor, board))) throw notFound("link");
  await tx.execute(sql`UPDATE public_link SET revoked_at = now(), revoked_by = ${actor.principal.id} WHERE id = ${link.id}`);
}

export interface AdminLinkRow {
  id: Id;
  /** Null when the admin can't read the board: its name isn't theirs to see. */
  board: { key: string; name: string } | null;
  view: string | null;
  createdBy: string;
  createdAt: string;
  expiresAt: string | null;
  hasPassword: boolean;
  embedded: boolean;
  allowCsv: boolean;
  state: LinkState;
  lastAccessAt: string | null;
  accesses: number;
}

/** Admins only. */
export async function listPublicLinks(tx: Tx, actor: Actor): Promise<AdminLinkRow[]> {
  if (actor.channel !== "ui" || actor.principal.kind !== "member" || actor.principal.role !== "admin" || actor.principal.deactivatedAt)
    throw forbidden("Only a manager can see the workspace's public links.");
  const scope = await loadAccessScope(tx, actor);
  const r = await rows<{ id: Id; board_id: Id; created_at: unknown; creator: string; last: unknown; n: number }>(tx, sql`
    SELECT l.id, l.board_id, l.created_at, p.name AS creator,
           (SELECT max(a.at) FROM public_link_access a WHERE a.link_id = l.id) AS last,
           (SELECT count(*)::int FROM public_link_access a WHERE a.link_id = l.id) AS n
    FROM public_link l JOIN principal p ON p.id = l.created_by
    WHERE l.workspace_id = ${actor.principal.workspaceId} AND l.revoked_at IS NULL
    ORDER BY l.created_at DESC`);
  const out: AdminLinkRow[] = [];
  for (const x of r) {
    const link = (await loadLinkRow(tx, { id: x.id }))!;
    const { state } = await linkState(tx, link);
    const b = scope.grants.has(x.board_id) ? scope.boards.get(x.board_id) : undefined;
    out.push({
      id: x.id, board: b ? { key: b.key, name: b.name } : null, view: b ? link.view_name : null,
      createdBy: x.creator, createdAt: iso(x.created_at)!, expiresAt: iso(link.expires_at), hasPassword: !!link.password_hash,
      allowCsv: link.allow_csv, embedded: link.embed_any || link.embed_origins.length > 0, state, lastAccessAt: iso(x.last), accesses: x.n,
    });
  }
  return out;
}
