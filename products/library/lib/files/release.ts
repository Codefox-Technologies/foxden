/**
 * What a file version's scan came to, and an admin's release of one (design §5.4, §16.4; 0050).
 *
 * A file version is held at the boundaries (shared, put in a room, exported, read by an agent) while it is
 * flagged: from the moment it is made until the extractor reads it clean (lib/files/extract.ts). Two
 * different things keep it flagged after that, and every screen and tool now says which:
 * - **it holds a credential**: the scan found something shaped like one (or it is a PDF made of a page
 *   that did, lib/render/jobs.ts);
 * - **it is not scanned**: Vulpes could not read its text (too large, no text layer, a type with no text
 *   to read, or a reader that failed), so nobody knows what it holds. A picture or a film is never held
 *   for this (lib/files/types.ts `heldWhenNotScanned`): it has no text to hold a credential.
 *
 * An admin who has looked at it may release either, with a reason: the release clears the version's flag,
 * one of the two things a version may change after it is made, so every boundary opens at once; a row in
 * `version_releases` and an audit row (`version.released`) say who, when, why and what it was held for. A
 * person releases, on screen; an agent never does. Only a file: a doc's text is fixed by editing it.
 */
import { REDACTED } from "@codefox/shared/files/credentials.ts";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { withPageLock } from "@/lib/doc/log";
import { audit, fileTexts, pages, users, versionReleases, versions, type NotScannedReason, type ReleaseHeld } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

/** The longest reason a release keeps (0050). */
export const MAX_RELEASE_REASON = 500;

export interface FileScan {
  /** `pending` until the extractor has read it. */
  state: "pending" | "scanned" | "not-scanned";
  /** Why it was not scanned, when it was not. */
  reason: NotScannedReason | null;
  /** Held at the boundaries now: flagged. */
  held: boolean;
  /** Held because it holds something shaped like a credential (as against unscanned or not yet scanned). */
  credential: boolean;
  /** An admin's release, when one let it go. */
  released: { by: string; at: Date; reason: string; held: ReleaseHeld } | null;
}

/** A blob version's scan, from its flag and its row in `file_texts`. An artifact is scanned as it is saved, so its flag is a credential even before the extractor reads it. */
export function scanOf(v: { kind: string; flagged: boolean; status: "scanned" | "not-scanned" | null; reason: NotScannedReason | null }, released: FileScan["released"] = null): FileScan {
  const state = v.status ?? "pending";
  const credential = v.flagged && state !== "not-scanned" && !(state === "pending" && v.kind === "file");
  return { state, reason: state === "not-scanned" ? v.reason : null, held: v.flagged, credential, released };
}

/** The scans of a page's file or artifact versions among `numbers`, by number (a doc's versions have none). */
export async function fileScans(dbx: DbOrTx, organisationId: string, pageId: string, numbers: number[]): Promise<Map<number, FileScan>> {
  if (!numbers.length) return new Map();
  const rows = await dbx
    .select({
      number: versions.number,
      kind: pages.kind,
      flagged: versions.credentialFlagged,
      blobHash: versions.blobHash,
      status: fileTexts.status,
      reason: fileTexts.reason,
      releasedBy: users.name,
      releasedAt: versionReleases.releasedAt,
      releaseReason: versionReleases.reason,
      releaseHeld: versionReleases.held,
    })
    .from(versions)
    .innerJoin(pages, and(eq(pages.organisationId, versions.organisationId), eq(pages.id, versions.pageId)))
    .leftJoin(fileTexts, eq(fileTexts.versionId, versions.id))
    .leftJoin(versionReleases, eq(versionReleases.versionId, versions.id))
    .leftJoin(users, and(eq(users.organisationId, versionReleases.organisationId), eq(users.id, versionReleases.releasedBy)))
    .where(and(eq(versions.organisationId, organisationId), eq(versions.pageId, pageId), inArray(versions.number, numbers)));
  const out = new Map<number, FileScan>();
  for (const r of rows) {
    if (r.kind === "doc" || !r.blobHash) continue;
    // A release counts while the flag it cleared stays clear.
    const released = r.releasedAt && !r.flagged ? { by: r.releasedBy ?? "Someone", at: r.releasedAt, reason: r.releaseReason!, held: r.releaseHeld! } : null;
    out.set(r.number, scanOf({ kind: r.kind, flagged: r.flagged, status: r.status, reason: r.reason }, released));
  }
  return out;
}

/**
 * The lines of a version's extracted text where a value was removed, at most `limit`, for an admin
 * deciding whether to release it: what the scanner took for a credential, with the value itself gone.
 */
export async function flaggedLines(dbx: DbOrTx, at: { organisationId: string; pageId: string; version: number }, limit = 5): Promise<Array<{ line: number; text: string }>> {
  const [row] = await dbx
    .select({ text: fileTexts.text })
    .from(fileTexts)
    .innerJoin(versions, eq(versions.id, fileTexts.versionId))
    .where(and(eq(versions.organisationId, at.organisationId), eq(versions.pageId, at.pageId), eq(versions.number, at.version)));
  const found: Array<{ line: number; text: string }> = [];
  for (const [i, line] of (row?.text ?? "").split("\n").entries()) {
    if (!line.includes(REDACTED)) continue;
    found.push({ line: i + 1, text: line.length > 200 ? `${line.slice(0, 200)}…` : line });
    if (found.length >= limit) break;
  }
  return found;
}

export type ReleaseResult =
  | { ok: true; held: ReleaseHeld }
  | { ok: false; reason: "forbidden" | "not-found" | "not-a-file" | "no-reason" | "not-held" | "pending"; message: string };

const refused = (reason: Exclude<ReleaseResult, { ok: true }>["reason"], message: string): ReleaseResult => ({ ok: false, reason, message });

/** An admin releases one version of a file page, with a reason, after looking at it. */
export async function releaseFileVersion(input: { actorId: string; organisationId: string; pageId: string; version: number; reason: string }, db: Db = getDb()): Promise<ReleaseResult> {
  const reason = input.reason.replace(/\s+/g, " ").trim();
  if (!reason) return refused("no-reason", "Say why it may leave Vulpes: the reason is kept with the release.");
  if (reason.length > MAX_RELEASE_REASON) return refused("no-reason", `A reason is at most ${MAX_RELEASE_REASON} characters.`);
  const [admin] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, input.actorId), eq(users.organisationId, input.organisationId), eq(users.role, "admin"), eq(users.kind, "person"), isNull(users.deactivatedAt)));
  if (!admin) return refused("forbidden", "Only a manager of the organisation releases a file.");
  // Not a space right (as a purge): an admin releases in any space of their organisation.
  const [page] = await db.select({ kind: pages.kind }).from(pages).where(and(eq(pages.id, input.pageId), eq(pages.organisationId, input.organisationId)));
  if (!page) return refused("not-found", "There is no such file.");
  if (page.kind !== "file") return refused("not-a-file", "Only a file is released: a doc's text is fixed by editing it.");

  // Under the page lock, as the extractor writes its finding (lib/files/extract.ts), so the two never cross.
  return withPageLock(db, input.pageId, async (tx): Promise<ReleaseResult> => {
    const [v] = await tx
      .select({ id: versions.id, flagged: versions.credentialFlagged, blobHash: versions.blobHash, status: fileTexts.status })
      .from(versions)
      .leftJoin(fileTexts, eq(fileTexts.versionId, versions.id))
      .where(and(eq(versions.organisationId, input.organisationId), eq(versions.pageId, input.pageId), eq(versions.number, input.version)))
      .for("update", { of: versions });
    if (!v?.blobHash) return refused("not-found", `This file has no version ${input.version} to release.`);
    if (!v.flagged) return refused("not-held", `Version ${input.version} is not held back: there is nothing to release.`);
    if (!v.status) return refused("pending", `Vulpes is still scanning version ${input.version}. Release it once the scan has finished, if it is still held.`);
    const held: ReleaseHeld = v.status === "not-scanned" ? "not-scanned" : "credential";
    await tx.update(versions).set({ credentialFlagged: false }).where(eq(versions.id, v.id));
    const release = { releasedBy: input.actorId, reason, held, releasedAt: new Date() };
    await tx.insert(versionReleases).values({ organisationId: input.organisationId, versionId: v.id, ...release }).onConflictDoUpdate({ target: versionReleases.versionId, set: release });
    await tx.insert(audit).values({
      id: newId("aud"),
      organisationId: input.organisationId,
      actorId: input.actorId,
      action: "version.released",
      subjectKind: "version",
      subjectId: v.id,
      reason,
      detail: { pageId: input.pageId, version: input.version, held },
    });
    return { ok: true, held };
  });
}
