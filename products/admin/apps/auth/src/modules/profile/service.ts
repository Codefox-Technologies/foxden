import { createHash } from "node:crypto";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { PEOPLE_PROFILE_VERSION, cleanPersonName, type PeopleProfiles } from "@codefox/shared/contracts/people-profile.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { generateToken } from "@/common/crypto";
import { env } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { appGrants, auditLog, identities, identityPhotos, PHOTO_TYPES } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { sniffLogoType } from "@/modules/brand/service";

/**
 * A person's one profile for the whole suite: their name and photo, edited on `/profile` and read by every
 * connected product through `GET /api/feed/people` (`@codefox/shared/contracts/people-profile.ts`).
 *
 * The photo arrives three ways, all ending in `savePhoto`: an upload (the page shrinks it in the browser first),
 * Google (the picture address a Google sign-in carries, fetched here so no product hotlinks Google), and Microsoft
 * (Graph, in a consent of its own). Its bytes are checked by their own first bytes, never by a name or a header,
 * because the route serves them to every product's pages.
 */

export const PHOTO_MAX_BYTES = 256 * 1024;
export const PHOTO_ROUTE = "/api/people/photo";

export type PhotoType = (typeof PHOTO_TYPES)[number];
export type PhotoSource = "upload" | "google" | "microsoft";

export class ProfileRefused extends Error {
  constructor(
    public readonly code: "bad_photo" | "photo_too_large" | "identity_not_found" | "photo_unreachable",
    message: string,
  ) {
    super(message);
    this.name = "ProfileRefused";
  }
}

export interface Profile {
  identityId: string;
  email: string;
  name: string | null;
  nameChosen: boolean;
  photoSource: "upload" | "google" | "microsoft" | "none" | null;
  /** The photo's public address, or null when there is none. */
  photoUrl: string | null;
}

/** Where a photo is fetched from. The key changes with the photo, so a copy fetched with it can be kept. */
export function photoUrl(key: string, origin: string = env().APP_ORIGIN): string {
  return `${origin.replace(/\/+$/, "")}${PHOTO_ROUTE}/${key}`;
}

export async function getProfile(db: DbOrTx, identityId: string): Promise<Profile | null> {
  const rows = await db
    .select({
      identityId: identities.id,
      email: identities.email,
      name: identities.name,
      nameChosen: identities.nameChosen,
      photoSource: identities.photoSource,
      key: identityPhotos.key,
    })
    .from(identities)
    .leftJoin(identityPhotos, eq(identityPhotos.identityId, identities.id))
    .where(eq(identities.id, identityId))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    identityId: row.identityId,
    email: row.email,
    name: row.name,
    nameChosen: row.nameChosen,
    photoSource: row.photoSource ?? null,
    photoUrl: row.key ? photoUrl(row.key) : null,
  };
}

/** The photo behind a public key, for the route. Null when there is none (replaced, removed, never was). */
export async function getPhotoByKey(db: DbOrTx, key: string): Promise<{ bytes: Buffer; type: PhotoType; sha256: string } | null> {
  if (!/^[A-Za-z0-9_-]{32,64}$/.test(key)) return null;
  const rows = await db
    .select({ bytes: identityPhotos.bytes, type: identityPhotos.contentType, sha256: identityPhotos.sha256 })
    .from(identityPhotos)
    .innerJoin(identities, eq(identities.id, identityPhotos.identityId))
    // A suspended person's face is not served: their profile is not shown anywhere either.
    .where(and(eq(identityPhotos.key, key), eq(identities.status, "active")))
    .limit(1);
  return rows[0] ?? null;
}

/** Check a photo's bytes: PNG, JPEG or WebP by their own signature, at most 256 KB. */
export function checkPhoto(bytes: Uint8Array): PhotoType {
  if (bytes.length === 0) throw new ProfileRefused("bad_photo", "Choose an image to upload.");
  if (bytes.length > PHOTO_MAX_BYTES) throw new ProfileRefused("photo_too_large", "That photo is larger than 256 KB. Use a smaller image.");
  const type = sniffLogoType(bytes);
  if (!type) throw new ProfileRefused("bad_photo", "A photo must be a PNG, JPEG or WebP image.");
  return type;
}

export interface SavePhotoOptions {
  source: PhotoSource;
  /** Google's picture address, kept so a sign-in can tell a new picture from this one. */
  sourceUrl?: string | null;
  /** Who did it: the person themself, or null for a sign-in that brought the picture in by itself. */
  actorIdentityId: string | null;
}

/** Store a new photo for a person, under a new key, and record how it came. */
export async function savePhoto(db: Db, identityId: string, bytes: Uint8Array, options: SavePhotoOptions): Promise<string> {
  const type = checkPhoto(bytes);
  const buffer = Buffer.from(bytes);
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const key = generateToken();
  await db.transaction(async (tx) => {
    const found = await tx.select({ id: identities.id }).from(identities).where(eq(identities.id, identityId)).limit(1);
    if (!found[0]) throw new ProfileRefused("identity_not_found", `no identity ${identityId}`);
    const values = { key, bytes: buffer, contentType: type, sha256, source: options.source, sourceUrl: options.sourceUrl ?? null, updatedAt: new Date() };
    await tx.insert(identityPhotos).values({ identityId, ...values }).onConflictDoUpdate({ target: identityPhotos.identityId, set: values });
    await tx.update(identities).set({ photoSource: options.source }).where(eq(identities.id, identityId));
    // Facts only: the photo is recorded as its hash and where it came from, never its bytes or its address.
    await writeAudit(tx, {
      actorIdentityId: options.actorIdentityId,
      action: "identity.photo_changed",
      entityType: "identity",
      entityId: identityId,
      after: { source: options.source, sha256, automatic: options.actorIdentityId === null },
    });
  });
  return key;
}

/** Remove a person's photo. Nothing brings one back by itself after this; only the person can. */
export async function removePhoto(db: Db, identityId: string, actorIdentityId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const removed = await tx.delete(identityPhotos).where(eq(identityPhotos.identityId, identityId)).returning({ source: identityPhotos.source });
    await tx.update(identities).set({ photoSource: "none" }).where(eq(identities.id, identityId));
    if (removed[0]) {
      await writeAudit(tx, {
        actorIdentityId,
        action: "identity.photo_removed",
        entityType: "identity",
        entityId: identityId,
        before: { source: removed[0].source },
      });
    }
  });
}

/** Let the name follow the person's Google or Microsoft account again, from their next sign-in. */
export async function followSignInName(db: Db, identityId: string, actorIdentityId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const updated = await tx
      .update(identities)
      .set({ nameChosen: false })
      .where(and(eq(identities.id, identityId), eq(identities.nameChosen, true)))
      .returning({ id: identities.id });
    if (updated[0]) {
      await writeAudit(tx, { actorIdentityId, action: "identity.name_reset", entityType: "identity", entityId: identityId });
    }
  });
}

/**
 * Everyone who may use `app`, as the product draws them: active people with a live grant to it. Agents are left
 * out (they have no face and are not signed in anywhere), and so is everybody the product has no business knowing.
 */
export async function peopleForApp(db: DbOrTx, app: AppId, origin?: string): Promise<PeopleProfiles> {
  const rows = await db
    .select({ email: identities.email, name: identities.name, key: identityPhotos.key })
    .from(appGrants)
    .innerJoin(identities, eq(identities.id, appGrants.identityId))
    .leftJoin(identityPhotos, eq(identityPhotos.identityId, identities.id))
    .where(and(eq(appGrants.app, app), isNull(appGrants.revokedAt), eq(identities.status, "active"), eq(identities.kind, "person")));
  // The Owner reads as Owner in every product, not as the level their grant there gives them.
  const owners = await db
    .select({ email: identities.email })
    .from(appGrants)
    .innerJoin(identities, eq(identities.id, appGrants.identityId))
    .where(and(eq(appGrants.app, "management"), eq(appGrants.role, "owner"), isNull(appGrants.revokedAt)));
  const isOwner = new Set(owners.map((o) => o.email));
  // Every app each of them may open, for the app switcher to list only those. An Owner manages every product, so
  // they get no list (absent reads as everything), as does anybody this read cannot see grants for.
  const grants = await db
    .select({ email: identities.email, app: appGrants.app })
    .from(appGrants)
    .innerJoin(identities, eq(identities.id, appGrants.identityId))
    .where(and(isNull(appGrants.revokedAt), eq(identities.status, "active"), eq(identities.kind, "person")));
  const appsOf = new Map<string, AppId[]>();
  for (const grant of grants) appsOf.set(grant.email, [...(appsOf.get(grant.email) ?? []), grant.app as AppId]);
  return {
    v: PEOPLE_PROFILE_VERSION,
    people: rows.map((row) => ({
      email: row.email,
      name: cleanPersonName(row.name),
      photoUrl: row.key ? photoUrl(row.key, origin) : null,
      ...(isOwner.has(row.email) ? { owner: true } : {}),
      ...(!isOwner.has(row.email) && appsOf.has(row.email) ? { apps: appsOf.get(row.email) } : {}),
    })),
  };
}

/** Google serves account pictures from these hosts only; anything else is not a Google picture. */
export function isGooglePictureUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && /(^|\.)googleusercontent\.com$/.test(url.hostname);
  } catch {
    return false;
  }
}

/** Ask Google for the picture at 512 pixels instead of the 96 a sign-in names (`=s96-c` at the end of the path). */
export function largerGooglePicture(value: string): string {
  return value.replace(/=s\d+(-c)?$/, "=s512-c");
}

/**
 * Fetch a Google account picture. The address came from a Google ID token, but it is still a fetch from this
 * server to an address somebody else chose, so it is held to Google's picture hosts, never follows a redirect, and
 * reads no more than the photo limit.
 */
export async function fetchGooglePicture(value: string, fetchImpl: typeof fetch = fetch): Promise<Uint8Array> {
  if (!isGooglePictureUrl(value)) throw new ProfileRefused("photo_unreachable", "That is not a Google account picture.");
  let response: Response;
  try {
    response = await fetchImpl(largerGooglePicture(value), { redirect: "error", signal: AbortSignal.timeout(5_000), headers: { accept: "image/*" } });
  } catch {
    throw new ProfileRefused("photo_unreachable", "Google did not answer. Try again in a moment.");
  }
  if (!response.ok) throw new ProfileRefused("photo_unreachable", "Google has no picture for that account.");
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > PHOTO_MAX_BYTES) throw new ProfileRefused("photo_too_large", "That photo is larger than 256 KB.");
  const bytes = new Uint8Array(await response.arrayBuffer());
  checkPhoto(bytes);
  return bytes;
}

/**
 * What a Google sign-in does with the picture it carries: bring it in when the person never chose a photo, or
 * refresh it when the photo they have is that same account's picture and it changed. Never over an upload, a
 * Microsoft photo or a removal. Best effort: a failure is a log line, never a failed sign-in.
 */
export async function importSignInPicture(db: Db, identityId: string, pictureUrl: string | null, fetchImpl: typeof fetch = fetch): Promise<void> {
  if (!pictureUrl || !isGooglePictureUrl(pictureUrl)) return;
  const rows = await db
    .select({ photoSource: identities.photoSource, sourceUrl: identityPhotos.sourceUrl })
    .from(identities)
    .leftJoin(identityPhotos, eq(identityPhotos.identityId, identities.id))
    .where(eq(identities.id, identityId))
    .limit(1);
  const row = rows[0];
  if (!row) return;
  const take = row.photoSource === null || (row.photoSource === "google" && row.sourceUrl !== pictureUrl);
  if (!take) return;
  try {
    const bytes = await fetchGooglePicture(pictureUrl, fetchImpl);
    await savePhoto(db, identityId, bytes, { source: "google", sourceUrl: pictureUrl, actorIdentityId: null });
  } catch (error) {
    console.warn(`[profile] sign-in picture not imported: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export interface PersonalActivityRow {
  id: string;
  action: string;
  /** The product an entry is about, when it names one (a grant, a link). */
  app: string | null;
  createdAt: Date;
  /** Who did it: null when the person did it themself or nobody did (a sync, a sign-in that imported a picture). */
  actorName: string | null;
  actorEmail: string | null;
  bySelf: boolean;
}

/**
 * What the activity log holds about one person, newest first: what they did, and what was done to them or for them
 * (their identity, their grants, their keys and links, which name them as `identityId`). Never the entries' bodies:
 * a product, who and when are what a person needs to recognise their own history.
 */
export async function personalActivity(db: DbOrTx, identityId: string, limit = 50): Promise<PersonalActivityRow[]> {
  const rows = await db
    .select({
      id: auditLog.id,
      action: auditLog.action,
      actorIdentityId: auditLog.actorIdentityId,
      app: sql<string | null>`coalesce(${auditLog.after}->>'app', ${auditLog.before}->>'app')`,
      createdAt: auditLog.createdAt,
      actorName: identities.name,
      actorEmail: identities.email,
    })
    .from(auditLog)
    .leftJoin(identities, eq(auditLog.actorIdentityId, identities.id))
    .where(
      or(
        eq(auditLog.actorIdentityId, identityId),
        and(eq(auditLog.entityType, "identity"), eq(auditLog.entityId, identityId)),
        sql`${auditLog.after}->>'identityId' = ${identityId}`,
        sql`${auditLog.before}->>'identityId' = ${identityId}`,
      ),
    )
    .orderBy(desc(auditLog.createdAt))
    .limit(Math.min(Math.max(limit, 1), 200));
  return rows.map((row) => {
    const bySelf = row.actorIdentityId === identityId;
    return {
      id: row.id,
      action: row.action,
      app: row.app,
      createdAt: row.createdAt,
      actorName: bySelf ? null : row.actorName,
      actorEmail: bySelf ? null : row.actorEmail,
      bySelf,
    };
  });
}
