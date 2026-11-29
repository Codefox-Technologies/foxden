/**
 * A member's frames (design §10): what the page view, history and the editor's preview ask for to draw an
 * artifact, and what they report when a frame misbehaves. Decided like every read: a page the viewer
 * cannot read, one in the trash (whose files are not served either), or a version that is not the
 * page's own is the same "not found".
 *
 * **The sandbox flag.** A page that sees its frame try to leave (a second load, or its `frame-src` guard
 * refusing a navigation) tears it down and reports it with the frame's token, which proves the frame was
 * served to it. When the report is from a signed-in member who can edit the page, in a frame served to them,
 * the version is then served with scripts off to everyone until an editor allows them again or saves a new
 * version. Anyone else's report (a room's visitor, a share link's reader, a member who only reads the page)
 * changes nothing about how the version is served: what a browser outside says about a frame is only a claim,
 * and one visitor must not be able to switch a page's scripts off for everyone. It is written down
 * (`artifact.frame_reported`, once per version and reporter) and the room's owner, or whoever made the share,
 * is told once per version, so someone who can edit the page looks at it. The reporting page has already torn
 * its own frame down. A draft is nobody's version and is never flagged.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { artifactOrigins, artifactSettings } from "@/lib/config/env";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { artifactMeta, audit, invitees, pages, rooms, shares, type ArtifactSection, type FrameMode } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { notify } from "@/lib/notifications/notify";
import { getPage } from "@/lib/pages/queries";
import { canEditPages, type Viewer } from "@/lib/spaces/access";
import { frameSrc } from "./csp";
import { mintFrameToken, servedFrame } from "./frame-token";
import { artifactVersion } from "./read";

export type MemberFrame =
  | { ok: true; src: string; token: string; mode: FrameMode; version: number | null; sections: ArtifactSection[]; readerFields: string[] }
  | { ok: false; reason: "not-found" | "forbidden" | "too-large"; message: string };

const NOT_FOUND = { ok: false as const, reason: "not-found" as const, message: "There is no interactive page there that you can open." };

/** A frame for one version of an artifact the viewer reads, or for their unsaved draft of one they edit. */
export async function memberFrame(db: DbOrTx, viewer: Viewer, pageId: string, which: { version: number } | { draft: string; baseVersion: number | null }): Promise<MemberFrame> {
  const page = await getPage(db, viewer, pageId);
  if (!page || page.trashedAt || page.kind !== "artifact") return NOT_FOUND;
  const settings = artifactSettings();
  let versionId: string | null = null;
  let mode: FrameMode = "scripts";
  let number: number | null = null;
  let meta = { sections: [] as ArtifactSection[], readerFields: [] as string[] };
  if ("draft" in which) {
    if (!canEditPages(page.space)) return { ok: false, reason: "forbidden", message: "Only someone who can edit this page previews a draft of it." };
    if (Buffer.byteLength(which.draft) > settings.maxBytes) return { ok: false, reason: "too-large", message: "That draft is larger than an interactive page may be." };
    if (which.baseVersion !== null) {
      const base = await artifactVersion(db, { organisationId: viewer.organisationId, pageId }, which.baseVersion);
      if (!base) return NOT_FOUND;
      versionId = base.id;
    }
  } else {
    const v = await artifactVersion(db, { organisationId: viewer.organisationId, pageId }, which.version);
    if (!v) return NOT_FOUND;
    versionId = v.id;
    number = v.number;
    mode = v.sandboxFlag ? "static" : "scripts";
    meta = { sections: v.sections, readerFields: v.readerFields };
  }
  const { token } = await mintFrameToken(
    db,
    { organisationId: viewer.organisationId, pageId, versionId, draftHtml: "draft" in which ? which.draft : null, audience: { kind: "member", userId: viewer.id }, base: "app", mode },
    settings.frameTtlMs,
  );
  return { ok: true, src: frameSrc(artifactOrigins(), "app", token), token, mode, version: number, ...meta };
}

/**
 * A frame that tried to leave, reported with its token. `by` is the signed-in member reporting it, or null for a
 * page outside (a room's, a share link's). Only a member who can edit the page, reporting a frame that was served
 * to them, flags the version (true when this call flagged it). Every other report is written down and its owner
 * told, and the version is served as before.
 */
export async function reportFrame(db: DbOrTx, token: string, by: Viewer | null): Promise<boolean> {
  const grant = await servedFrame(db, token);
  if (!grant?.versionId) return false;
  if (by && grant.audience.kind === "member" && grant.audience.userId === by.id && by.organisationId === grant.organisationId) {
    const page = await getPage(db, by, grant.pageId);
    if (page && canEditPages(page.space)) {
      const flagged = await db
        .update(artifactMeta)
        .set({ sandboxFlag: "navigated", sandboxFlaggedAt: sql`now()` })
        .where(and(eq(artifactMeta.organisationId, grant.organisationId), eq(artifactMeta.versionId, grant.versionId), isNull(artifactMeta.sandboxFlag)))
        .returning({ id: artifactMeta.versionId });
      return flagged.length > 0;
    }
  }
  await recordReport(db, grant, by);
  return false;
}

/** A report that flags nothing: one audit row per version and reporter, and its owner told once per version. */
async function recordReport(db: DbOrTx, grant: NonNullable<Awaited<ReturnType<typeof servedFrame>>>, by: Viewer | null): Promise<void> {
  const reporter = grant.audience.kind === "member" ? grant.audience.userId : grant.audience.subjectId;
  // One row per version and reporter, however many reports arrive at once: the look and the write are one
  // transaction, held on that pair's own lock.
  return db.transaction(async (tx) => record(tx, grant, by, reporter));
}

async function record(db: Tx, grant: NonNullable<Awaited<ReturnType<typeof servedFrame>>>, by: Viewer | null, reporter: string): Promise<void> {
  await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`frame-report:${grant.versionId}:${reporter}`}, 0))`);
  const [before] = await db
    .select({ id: audit.id })
    .from(audit)
    .where(and(eq(audit.organisationId, grant.organisationId), eq(audit.action, "artifact.frame_reported"), eq(audit.subjectId, grant.pageId), sql`${audit.detail}->>'versionId' = ${grant.versionId}`, sql`${audit.detail}->>'reporter' = ${reporter}`))
    .limit(1);
  if (before) return;
  await db.insert(audit).values({
    id: newId("aud"),
    organisationId: grant.organisationId,
    actorId: by?.organisationId === grant.organisationId ? by.id : null,
    action: "artifact.frame_reported",
    subjectKind: "page",
    subjectId: grant.pageId,
    detail: { versionId: grant.versionId, audience: grant.audience.kind, reporter, flagged: false },
  });
  const [page] = await db.select({ title: pages.title }).from(pages).where(and(eq(pages.organisationId, grant.organisationId), eq(pages.id, grant.pageId)));
  const said = {
    organisationId: grant.organisationId,
    kind: "frame.reported",
    title: `${page?.title ?? "An interactive page"} may have tried to leave its frame`,
    dedupeKey: `frame-reported:${grant.versionId}`,
  };
  const body = "A visitor's browser reported it. Nothing changed for anyone: the page still runs its scripts. Open it and, if it does misbehave, save a version that does not.";
  if (grant.audience.kind === "room") {
    // A visitor's preview is its manager looking: there is nobody else to tell.
    const [room] = await db
      .select({ id: rooms.id, ownerId: rooms.ownerId, name: rooms.name })
      .from(invitees)
      .innerJoin(rooms, and(eq(rooms.organisationId, invitees.organisationId), eq(rooms.id, invitees.roomId)))
      .where(and(eq(invitees.organisationId, grant.organisationId), eq(invitees.id, grant.audience.subjectId)));
    if (room) await notify(db, [{ ...said, userId: room.ownerId, body, href: `/rooms/${room.id}`, roomId: room.id, context: room.name }]);
  } else if (grant.audience.kind === "share") {
    const [share] = await db.select({ createdBy: shares.createdBy }).from(shares).where(and(eq(shares.organisationId, grant.organisationId), eq(shares.id, grant.audience.subjectId)));
    if (share) await notify(db, [{ ...said, userId: share.createdBy, body, href: `/p/${grant.pageId}`, pageId: grant.pageId }]);
  }
}

/** An editor lets a flagged version run its scripts again. */
export async function clearSandboxFlag(db: DbOrTx, viewer: Viewer, pageId: string, version: number): Promise<void> {
  const page = await getPage(db, viewer, pageId);
  if (!page || page.kind !== "artifact") throw new Error("There is no interactive page there that you can open.");
  if (!canEditPages(page.space)) throw new Error("Only someone who can edit this page allows its scripts again.");
  const v = await artifactVersion(db, { organisationId: viewer.organisationId, pageId }, version);
  if (!v) throw new Error("This page has no such version.");
  await db.update(artifactMeta).set({ sandboxFlag: null, sandboxFlaggedAt: null }).where(and(eq(artifactMeta.organisationId, viewer.organisationId), eq(artifactMeta.versionId, v.id)));
}
