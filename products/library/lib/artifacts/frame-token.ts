/**
 * The tokens that open an artifact's frame and its media (design §10, §16.3). Nothing
 * else does: the frame and media routes read no session, so a token is the whole of what a request is
 * allowed, and it is decided again on every use.
 *
 * - A **frame token** is minted when a page draws the frame, works once (spending it stamps `used_at`
 *   in the statement that checks it is unspent and unexpired, so two requests racing cannot both have
 *   it) and expires after `LIBRARY_FRAME_TOKEN_SECONDS`. A frame that navigates itself back to its own
 *   URL meets a spent token, a 404 and its page tearing it down.
 * - A **media token** is minted as the frame is served, and works for every asset of that one version
 *   until `LIBRARY_MEDIA_TOKEN_HOURS`, because a video asks for its bytes in many ranges.
 * - A **folder grant** is made beside it, for the same version and audience, and found by the frame's own
 *   token (its row's id is the SHA-256 of `folder:<frame token>`, which no token can be). It opens the
 *   version's pictures, video and audio by name under the frame's address (folder.ts). The frame's
 *   address is in the page around it, so unlike a media token this one is short: it lasts
 *   `FOLDER_GRANT_MS` and a file served from it renews it, up to the media token's own life.
 *
 * Each is bound to an organisation, a page, a version (or an editor's draft), an audience, an origin
 * (`base`: the app's frame paths or the rooms') and a mode. The token is 32 random bytes and the row
 * holds only its SHA-256, so a database read never yields a working link.
 *
 * **The audience** is who the frame is for, checked at every use as well as at the mint: a member must
 * still be active, still read the page (and Foxden Admin must still let them in, where it decides),
 * and the page must not be in the trash. Shares and rooms bring their own audiences (`share`, `room`):
 * a share's is decided by lib/shares/frames.ts, a room invitee's by lib/rooms/frames.ts.
 */
import { createHash, randomBytes } from "node:crypto";
import { logAccessDecision } from "@codefox/shared/auth/grants.ts";
import { and, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import { decideAccess } from "@/lib/access/feed";
import type { DbOrTx } from "@/lib/db/client";
import { frameTokens, users, versions, type FrameBase, type FrameMode } from "@/lib/db/schema";
import { getPage } from "@/lib/pages/queries";
import { roomMayRead } from "@/lib/rooms/frames";
import { shareMayRead } from "@/lib/shares/frames";

export const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const digest = (token: string) => createHash("sha256").update(token).digest("hex");

export type Audience = { kind: "member"; userId: string } | { kind: "share" | "room"; subjectId: string };

export interface FrameGrant {
  organisationId: string;
  pageId: string;
  versionId: string | null;
  draftHtml: string | null;
  audience: Audience;
  base: FrameBase;
  mode: FrameMode;
  expiresAt: Date;
}

export interface MintInput {
  organisationId: string;
  pageId: string;
  versionId: string | null;
  draftHtml?: string | null;
  audience: Audience;
  base: FrameBase;
  mode: FrameMode;
}

async function insert(db: DbOrTx, purpose: "frame" | "media", m: MintInput, ttlMs: number, now: Date): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + ttlMs);
  await db.insert(frameTokens).values({
    id: digest(token),
    organisationId: m.organisationId,
    purpose,
    pageId: m.pageId,
    versionId: m.versionId,
    draftHtml: m.draftHtml ?? null,
    audience: m.audience.kind,
    userId: m.audience.kind === "member" ? m.audience.userId : null,
    subjectId: m.audience.kind === "member" ? null : m.audience.subjectId,
    base: m.base,
    mode: m.mode,
    expiresAt,
  });
  return { token, expiresAt };
}

/** A frame token. The caller has decided the audience may read the page (and, for a draft, edit it). */
export function mintFrameToken(db: DbOrTx, m: MintInput, ttlMs: number, now = new Date()) {
  return insert(db, "frame", m, ttlMs, now);
}

/** The media token for a frame being served: the same page, version, audience and origin, no draft. */
export async function mintMediaToken(db: DbOrTx, grant: FrameGrant, ttlMs: number, now = new Date()): Promise<string> {
  if (!grant.versionId) throw new Error("a draft's media is its version's");
  return (await insert(db, "media", { ...grant, draftHtml: null }, ttlMs, now)).token;
}

const grantOf = (row: typeof frameTokens.$inferSelect): FrameGrant => ({
  organisationId: row.organisationId,
  pageId: row.pageId,
  versionId: row.versionId,
  draftHtml: row.draftHtml,
  audience: row.audience === "member" ? { kind: "member", userId: row.userId! } : { kind: row.audience, subjectId: row.subjectId! },
  base: row.base,
  mode: row.mode,
  expiresAt: row.expiresAt,
});

/** Spends a frame token on its own origin's route: the grant, or null for one unknown, spent, expired or another origin's. */
export async function useFrameToken(db: DbOrTx, token: string, base: FrameBase, now = new Date()): Promise<FrameGrant | null> {
  if (!TOKEN.test(token)) return null;
  const [row] = await db
    .update(frameTokens)
    .set({ usedAt: now })
    .where(and(eq(frameTokens.id, digest(token)), eq(frameTokens.purpose, "frame"), eq(frameTokens.base, base), isNull(frameTokens.usedAt), gt(frameTokens.expiresAt, now)))
    .returning();
  return row ? grantOf(row) : null;
}

/** How long a frame's folder stays open after its last use (frame-token.ts's header). */
export const FOLDER_GRANT_MS = 60 * 60 * 1000;
const folderId = (frameToken: string) => digest(`folder:${frameToken}`);

/** The folder grant of a frame being served: the frame's own page, version, audience and origin. */
export async function mintFolderGrant(db: DbOrTx, grant: FrameGrant, frameToken: string, now = new Date()): Promise<void> {
  if (!grant.versionId) throw new Error("a draft's folder is its version's");
  const m = grant.audience;
  await db
    .insert(frameTokens)
    .values({
      id: folderId(frameToken),
      organisationId: grant.organisationId,
      purpose: "media",
      pageId: grant.pageId,
      versionId: grant.versionId,
      draftHtml: null,
      audience: m.kind,
      userId: m.kind === "member" ? m.userId : null,
      subjectId: m.kind === "member" ? null : m.subjectId,
      base: grant.base,
      mode: grant.mode,
      expiresAt: new Date(now.getTime() + FOLDER_GRANT_MS),
    })
    .onConflictDoNothing();
}

/** A folder grant: what a frame's grant says, and when the frame was served and the folder shuts. */
export interface FolderGrant extends FrameGrant {
  served: Date;
  until: Date;
}

/**
 * A frame's folder grant, found by the frame's token: null for one unknown, expired or another origin's. Looking
 * renews nothing: `keepFolderOpen` does, once a file has been found for someone who may have it.
 */
export async function folderGrant(db: DbOrTx, frameToken: string, base: FrameBase, now = new Date()): Promise<FolderGrant | null> {
  if (!TOKEN.test(frameToken)) return null;
  const [row] = await db
    .select()
    .from(frameTokens)
    .where(and(eq(frameTokens.id, folderId(frameToken)), eq(frameTokens.purpose, "media"), eq(frameTokens.base, base), gt(frameTokens.expiresAt, now)));
  return row ? { ...grantOf(row), served: row.createdAt, until: row.expiresAt } : null;
}

/**
 * A folder that was just used stays open `FOLDER_GRANT_MS` from now, never past `mediaTtlMs` from the frame's
 * serving. Written only once less than half its time is left, so a page of pictures is one write, not one each.
 */
export async function keepFolderOpen(db: DbOrTx, frameToken: string, grant: Pick<FolderGrant, "served" | "until">, mediaTtlMs: number, now = new Date()): Promise<void> {
  const next = Math.min(grant.served.getTime() + mediaTtlMs, now.getTime() + FOLDER_GRANT_MS);
  if (grant.until.getTime() - now.getTime() >= FOLDER_GRANT_MS / 2 || next <= grant.until.getTime()) return;
  await db.update(frameTokens).set({ expiresAt: new Date(next) }).where(eq(frameTokens.id, folderId(frameToken)));
}

/** A media token's grant, without spending it: null for one unknown, expired or another origin's. */
export async function mediaGrant(db: DbOrTx, token: string, base: FrameBase, now = new Date()): Promise<FrameGrant | null> {
  if (!TOKEN.test(token)) return null;
  const [row] = await db
    .select()
    .from(frameTokens)
    .where(and(eq(frameTokens.id, digest(token)), eq(frameTokens.purpose, "media"), eq(frameTokens.base, base), gt(frameTokens.expiresAt, now)));
  return row ? grantOf(row) : null;
}

/**
 * The frame token a page reports a misbehaving frame with: it must have been served (spent), so only
 * someone the frame was drawn for can report it. Null for a draft's, which is nobody's version.
 */
export async function servedFrame(db: DbOrTx, token: string): Promise<FrameGrant | null> {
  if (!TOKEN.test(token)) return null;
  const [row] = await db
    .select()
    .from(frameTokens)
    .where(and(eq(frameTokens.id, digest(token)), eq(frameTokens.purpose, "frame"), isNotNull(frameTokens.usedAt), isNull(frameTokens.draftHtml)));
  return row ? grantOf(row) : null;
}

/** Whether a member may still read the page: active in its organisation, let in by Admin where it decides, and the page readable and live. */
async function memberMayRead(db: DbOrTx, grant: FrameGrant & { audience: { kind: "member" } }, opts: { checkFeed: boolean }): Promise<boolean> {
  const [user] = await db
    .select({ id: users.id, organisationId: users.organisationId, role: users.role })
    .from(users)
    .where(and(eq(users.id, grant.audience.userId), eq(users.organisationId, grant.organisationId), isNull(users.deactivatedAt)));
  if (!user) return false;
  if (opts.checkFeed && !logAccessDecision(user.id, await decideAccess(user.id))) return false;
  const page = await getPage(db, user, grant.pageId);
  return !!page && !page.trashedAt;
}

/** Shares (lib/shares/frames.ts) and rooms (lib/rooms/frames.ts) decide their own audiences. */
export const AUDIENCES: Record<"share" | "room", (db: DbOrTx, grant: FrameGrant) => Promise<boolean>> = {
  share: (db, grant) => shareMayRead(db, grant),
  room: (db, grant) => roomMayRead(db, grant),
};

/**
 * Whether the grant's audience may still read what it opens, decided now: the page as above, and the
 * version still the page's own, not purged. `checkFeed` (the routes) asks Foxden Admin too.
 */
export async function audienceMayRead(db: DbOrTx, grant: FrameGrant, opts: { checkFeed?: boolean } = {}): Promise<boolean> {
  if (grant.versionId) {
    const [v] = await db
      .select({ id: versions.id })
      .from(versions)
      .where(and(eq(versions.id, grant.versionId), eq(versions.pageId, grant.pageId), eq(versions.organisationId, grant.organisationId), isNotNull(versions.blobHash)));
    if (!v) return false;
  }
  if (grant.audience.kind === "member") return memberMayRead(db, grant as FrameGrant & { audience: { kind: "member" } }, { checkFeed: opts.checkFeed ?? false });
  return AUDIENCES[grant.audience.kind](db, grant);
}

/** Tokens a day past their expiry: nothing can use them (the sweeper's pass). */
export async function deleteExpiredFrameTokens(db: DbOrTx): Promise<number> {
  const gone = await db.delete(frameTokens).where(sql`${frameTokens.expiresAt} < now() - interval '1 day'`).returning({ id: frameTokens.id });
  return gone.length;
}
