import "server-only";
import { mapLimit, NO_RETRY } from "@codefox/shared/integrations/api";
import { ProviderApiError } from "@codefox/shared/integrations/errors";
import { googleListContacts, googleListDirectoryPeople } from "@codefox/shared/integrations/google-api";
import { GRAPH_BASE, graphAll, graphBytes } from "@codefox/shared/integrations/graph-api";
import { featureScopes, grantedFeatures } from "@codefox/shared/integrations/scopes";
import { createHash } from "node:crypto";
import { getDb, markPeopleImagesRefreshed } from "./db";

/**
 * People-image cache + resolver.
 *
 * Fills the "who is this person?" gap for attendees who haven't signed in yet
 * (so `users.image` is empty). Two additive sources, one cache table, one
 * resolver, all org-scoped so photos never cross tenant boundaries.
 *
 * Sources (in cascade order at read time):
 *   1. `users.image`             — the teammate signed in via SSO
 *   2. `people_images`           — imported from Google People API (directory
 *                                  or contacts), or from the Microsoft 365
 *                                  directory through Graph, OR filled by a
 *                                  prior gravatar probe
 *   3. Gravatar HEAD probe       — public, no auth, only while ARCTIC_GRAVATAR=on; only recorded as a source
 *                                  hint, we still fetch fresh URLs each time
 *   4. null                      — caller renders initials
 *
 * Google hands over a photo's address; Graph hands over the photo itself. So a
 * Microsoft photo is kept in the same column as a `data:` URL of a small
 * raster image (`photoDataUrl`), served by the image proxy as bytes rather
 * than a redirect, and never copied into `users.image` (that value rides in
 * the session cookie).
 */

export interface FetchedPerson {
  email: string;
  displayName?: string;
  photoUrl?: string;
}

export type ImageSource = "users" | "google_directory" | "google_contact" | "microsoft_directory" | "gravatar";

/**
 * The set of hosts we're willing to redirect the browser to (image proxy) and
 * to persist into `people_images.image_url` (upsert).
 *
 * WHY: The upsert path takes whatever Google People API returns as `photoUrl`,
 * and the read path 302-redirects the browser to it. Without a check, a rogue
 * `photoUrl` (poisoned personal Google Contact, future Google API shape change,
 * a manual admin write) turns every avatar render into a click-tracker
 * (`https://tracker.evil/beacon.gif?u=…`) for every teammate viewing that
 * email. The allowlist locks the destination to hosts we already trust.
 *
 * Kept intentionally short. Google serves user + workspace photos from
 * `*.googleusercontent.com` (`lh1..lh6..googleusercontent.com` for photos,
 * `lh3.googleusercontent.com` for hosted uploads). `gstatic.com` is the
 * default-avatar CDN. Gravatar is our fallback. Anything else → drop.
 */
const IMAGE_HOST_ALLOWLIST_SUFFIXES = [
  ".googleusercontent.com",
  ".gstatic.com",
  "gravatar.com",
] as const;

export function isSafeImageUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return IMAGE_HOST_ALLOWLIST_SUFFIXES.some((suffix) =>
    suffix.startsWith(".") ? host.endsWith(suffix) : host === suffix
  );
}

/**
 * The raster types a stored photo may be. Never SVG: an SVG is a document that
 * can carry script, and these bytes are served from this app's own origin.
 */
const PHOTO_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
/** A 96px directory photo is a few kilobytes; anything near this is not one. */
const MAX_PHOTO_BYTES = 200_000;

/** The type the bytes say they are (their signature, never a header), or null. */
function sniffPhotoType(b: Uint8Array): (typeof PHOTO_TYPES)[number] | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "image/gif";
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}

/** A photo's bytes as the `data:` URL the cache keeps, or null when they are not a small raster image. */
export function photoDataUrl(bytes: ArrayBuffer): string | null {
  const b = new Uint8Array(bytes);
  if (b.length === 0 || b.length > MAX_PHOTO_BYTES) return null;
  const type = sniffPhotoType(b);
  return type ? `data:${type};base64,${Buffer.from(b).toString("base64")}` : null;
}

const DATA_URL_RE = /^data:(image\/(?:jpeg|png|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/;

/**
 * A stored photo the proxy may serve itself, decoded, or null. Checked again on
 * the way out (type, size, signature), for the reason `isSafeImageUrl` is: a
 * row written by hand must not turn the proxy into something else.
 */
export function storedPhoto(url: string): { type: string; bytes: Buffer } | null {
  const m = DATA_URL_RE.exec(url);
  if (!m) return null;
  const bytes = Buffer.from(m[2]!, "base64");
  if (bytes.length === 0 || bytes.length > MAX_PHOTO_BYTES || sniffPhotoType(bytes) !== m[1]) return null;
  return { type: m[1]!, bytes };
}

/** What the cache may hold for a source: an allowlisted address, or (Microsoft only) a stored photo. */
function isStorableImage(imageUrl: string, source: ImageSource): boolean {
  return source === "microsoft_directory" ? storedPhoto(imageUrl) !== null : isSafeImageUrl(imageUrl);
}

interface GPhoto {
  url?: string;
  default?: boolean;
  metadata?: { primary?: boolean; source?: { type?: string } };
}
interface GEmail {
  value?: string;
  metadata?: { primary?: boolean };
}
interface GName {
  displayName?: string;
  metadata?: { primary?: boolean };
}
interface GPerson {
  emailAddresses?: GEmail[];
  photos?: GPhoto[];
  names?: GName[];
}
interface GListResponse {
  people?: GPerson[];
  connections?: GPerson[];
  nextPageToken?: string;
}

/** Prefer the primary entry, else the first non-empty one. */
function pickPrimary<T extends { metadata?: { primary?: boolean } }>(items: T[] | undefined): T | undefined {
  if (!items?.length) return undefined;
  return items.find((it) => it.metadata?.primary) ?? items[0];
}

function toFetchedPerson(p: GPerson): FetchedPerson | null {
  const email = pickPrimary(p.emailAddresses)?.value?.trim().toLowerCase();
  if (!email) return null;
  const displayName = pickPrimary(p.names)?.displayName?.trim() || undefined;
  const photo = pickPrimary(p.photos);
  // Google returns `default: true` for auto-generated placeholder circles; skip
  // those — they don't tell us anything the initials fallback wouldn't.
  const photoUrl = photo && !photo.default ? photo.url?.trim() || undefined : undefined;
  return { email, displayName, photoUrl };
}

/**
 * Workspace directory listing (requires `directory.readonly`). Paginates via
 * `nextPageToken`, capped at 20 pages so a runaway loop can't spin the box.
 */
export async function fetchDirectoryPeople(accessToken: string): Promise<FetchedPerson[]> {
  const out: FetchedPerson[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 20; page++) {
    const data = (await googleListDirectoryPeople(accessToken, { pageToken })) as GListResponse;
    for (const p of data.people ?? []) {
      const fp = toFetchedPerson(p);
      if (fp) out.push(fp);
    }
    pageToken = data.nextPageToken;
    if (!pageToken) break;
  }
  return out;
}

/**
 * The user's own contacts (requires `contacts.readonly`). Same shape as
 * directory listing. Larger `pageSize` because contact lists tend to be small.
 */
export async function fetchContacts(accessToken: string): Promise<FetchedPerson[]> {
  const out: FetchedPerson[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 20; page++) {
    const data = (await googleListContacts(accessToken, { pageToken })) as GListResponse;
    for (const p of data.connections ?? []) {
      const fp = toFetchedPerson(p);
      if (fp) out.push(fp);
    }
    pageToken = data.nextPageToken;
    if (!pageToken) break;
  }
  return out;
}

/** People whose photos one refresh asks for, and how many photo requests run at once. */
const MICROSOFT_PHOTO_LIMIT = 500;
const MICROSOFT_PHOTO_CONCURRENCY = 4;

interface GraphUser {
  id?: string;
  mail?: string | null;
  userPrincipalName?: string | null;
}

/**
 * The Microsoft 365 directory's photos, Google's directory import on Graph
 * (requires `User.ReadBasic.All`, the `directory` feature). Lists the tenant's
 * people (`mail`, else a UPN that is an address; never a `#EXT#` guest UPN),
 * then asks for each one's 96px photo, at most {@link MICROSOFT_PHOTO_LIMIT}
 * per refresh. Somebody with no photo is skipped. A 403 is thrown: it means the
 * permission was not granted, and every other person would say the same.
 */
export async function fetchMicrosoftDirectoryPhotos(accessToken: string): Promise<Array<{ email: string; imageUrl: string }>> {
  const { items } = await graphAll<GraphUser>(
    accessToken,
    `${GRAPH_BASE}/users?$select=id,mail,userPrincipalName&$top=999`,
    undefined,
    { maxPages: 5 },
  );
  const people = items
    .map((u) => {
      const address = [u.mail, u.userPrincipalName]
        .map((v) => v?.trim().toLowerCase() ?? "")
        .find((v) => v.includes("@") && !v.includes("#ext#"));
      return u.id && address ? { id: u.id, email: address } : null;
    })
    .filter((p): p is { id: string; email: string } => p !== null)
    .slice(0, MICROSOFT_PHOTO_LIMIT);
  const photos = await mapLimit(people, MICROSOFT_PHOTO_CONCURRENCY, async (p) => {
    try {
      const bytes = await graphBytes(accessToken, `${GRAPH_BASE}/users/${encodeURIComponent(p.id)}/photos/96x96/$value`, {
        retry: NO_RETRY,
      });
      const imageUrl = photoDataUrl(bytes);
      return imageUrl ? { email: p.email, imageUrl } : null;
    } catch (err) {
      if (err instanceof ProviderApiError && (err.kind === "forbidden" || err.kind === "auth_revoked")) throw err;
      return null;
    }
  });
  return photos.filter((p): p is { email: string; imageUrl: string } => p !== null);
}

/**
 * Bulk-upsert into `people_images` for one org. Also opportunistically fills
 * `users.image` for matched rows that still have no photo — so a teammate who
 * later signs in via SSO doesn't lose the imported picture just because they
 * haven't logged in yet.
 *
 * Returns row-counts so the caller can show progress ("Imported N photos").
 *
 * Each chunk runs in a single transaction so a partial chunk never leaves
 * half of its imports staged.
 */
export async function upsertPeopleImages(
  orgId: string,
  entries: Array<{ email: string; imageUrl: string; source: ImageSource }>,
  opts?: {
    /**
     * If set, google_contact entries whose email domain doesn't match this are
     * dropped before write. Prevents "personal contacts poison the org cache":
     * user's private contacts should only touch their own view, but people_images
     * is org-shared. Directory entries pass through — they came from the
     * workspace directory, so they're intrinsically same-org.
     */
    orgDomain?: string;
    /** Callback for a chunk-complete tick so callers can log/progress-report. */
    onChunk?: (info: { processed: number; total: number }) => void;
  }
): Promise<{ upserted: number; usersUpdated: number; dropped: number }> {
  const db = getDb();
  if (!db || entries.length === 0) return { upserted: 0, usersUpdated: 0, dropped: 0 };

  // Dedupe by email (last write wins) so a bulk insert can't collide with
  // itself on the (org_id, email) uniqueness. Also normalizes casing.
  const byEmail = new Map<string, { email: string; imageUrl: string; source: ImageSource }>();
  for (const e of entries) {
    byEmail.set(e.email.toLowerCase(), { ...e, email: e.email.toLowerCase() });
  }

  // Safety filter: drop rows whose imageUrl isn't in the allowlist, and drop
  // contact-source rows outside the caller's org domain. The counts show up
  // in the response so operators can spot a poisoning attempt.
  const orgDomain = opts?.orgDomain?.toLowerCase();
  let dropped = 0;
  const rows: Array<{ email: string; imageUrl: string; source: ImageSource }> = [];
  for (const r of byEmail.values()) {
    if (!isStorableImage(r.imageUrl, r.source)) {
      dropped++;
      continue;
    }
    if (r.source === "google_contact" && orgDomain) {
      const domain = r.email.split("@")[1]?.toLowerCase();
      if (domain !== orgDomain) {
        dropped++;
        continue;
      }
    }
    rows.push(r);
  }

  if (rows.length === 0) return { upserted: 0, usersUpdated: 0, dropped };

  const runChunk = (batch: Array<{ email: string; imageUrl: string; source: ImageSource }>) =>
    db.begin(async (tx) => {
      let upserted = 0;
      let usersUpdated = 0;
      for (const r of batch) {
        const info = await tx`
          insert into people_images (org_id, email, image_url, source)
          values (${orgId}, ${r.email}, ${r.imageUrl}, ${r.source})
          on conflict (org_id, email) do update
            set image_url  = excluded.image_url,
                source     = excluded.source,
                fetched_at = arctic_now()`;
        // `count` is the affected-row count — an upsert on a new key returns 1,
        // on an existing key also 1. Treat as "one entry processed" either way
        // for the progress counter.
        if (info.count > 0) upserted++;
        // A stored Microsoft photo stays in the cache only: users.image rides
        // in the session cookie, and the proxy serves the cache row anyway.
        if (r.source === "microsoft_directory") continue;
        // Second-pass fill for users.image: never overwrite an existing photo,
        // so the SSO-provided picture always wins. Case-insensitive email
        // match; org isolation via the org_id predicate.
        const uinfo = await tx`
          update users
             set image = ${r.imageUrl}
           where org_id = ${orgId}
             and lower(email) = ${r.email}
             and (image is null or image = '')`;
        if (uinfo.count > 0) usersUpdated++;
      }
      return { upserted, usersUpdated };
    });

  // Chunk the work so one transaction never holds its row locks for the whole
  // org import (thousands of contacts + directory people), and so progress can
  // be reported per chunk. Each chunk is still a single atomic transaction — a
  // crash halfway through leaves earlier chunks committed, which is fine (the
  // cache is an idempotent upsert).
  const CHUNK_SIZE = 500;
  let upserted = 0;
  let usersUpdated = 0;
  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const chunk = rows.slice(i, i + CHUNK_SIZE);
    const r = await runChunk(chunk);
    upserted += r.upserted;
    usersUpdated += r.usersUpdated;
    opts?.onChunk?.({ processed: Math.min(i + CHUNK_SIZE, rows.length), total: rows.length });
  }

  return { upserted, usersUpdated, dropped };
}

/** People API scope that unlocks the org directory (photo import gate). */
export const DIRECTORY_SCOPE = featureScopes("google", "directory")[0]!;

/**
 * Whether a connection may import teammate photos: Google's People scope, or
 * Microsoft's `directory` feature (`User.ReadBasic.All`), each read in its own
 * provider's vocabulary so neither can satisfy the other's gate.
 */
export function hasPhotoScope(conn: { provider?: string | null; grantedScopes?: string[] | null }): boolean {
  const granted = conn.grantedScopes ?? [];
  const provider = conn.provider ?? "google";
  if (provider === "google") return granted.includes(DIRECTORY_SCOPE);
  if (provider === "microsoft") return grantedFeatures("microsoft", granted).includes("directory");
  return false;
}

/**
 * Refresh one org's people-image cache from the People API. Individual endpoint
 * failures are swallowed inside the fetchers — either directory or contacts
 * landing is enough for the org to have fresher photos, and one org's failure
 * shouldn't stop a multi-org sweep. Shared by the cron piggyback (lib/sync.ts),
 * the OAuth callback's first-connect import, and /api/calendar/import-photos.
 *
 * `provider` says whose token it is: a Microsoft one reads the directory's
 * photos through Graph instead (`fetchMicrosoftDirectoryPhotos`), failures
 * swallowed the same way.
 */
export async function refreshPeopleImagesForOrg(
  orgId: string,
  accessToken: string,
  orgDomain: string,
  provider: "google" | "microsoft" = "google",
): Promise<void> {
  if (provider === "microsoft") {
    const photos = await fetchMicrosoftDirectoryPhotos(accessToken).catch((err) => {
      console.error(`[people-images] Microsoft directory photos failed for org=${orgId}: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    });
    await upsertPeopleImages(orgId, photos.map((p) => ({ ...p, source: "microsoft_directory" as const })));
    await markPeopleImagesRefreshed(orgId);
    return;
  }
  const [directory, contacts] = await Promise.all([
    fetchDirectoryPeople(accessToken).catch(
      () => [] as Awaited<ReturnType<typeof fetchDirectoryPeople>>,
    ),
    fetchContacts(accessToken).catch(
      () => [] as Awaited<ReturnType<typeof fetchContacts>>,
    ),
  ]);
  const entries: Array<{ email: string; imageUrl: string; source: ImageSource }> = [];
  for (const p of contacts) {
    if (p.email && p.photoUrl) {
      entries.push({
        email: p.email.toLowerCase(),
        imageUrl: p.photoUrl,
        source: "google_contact",
      });
    }
  }
  for (const p of directory) {
    if (p.email && p.photoUrl) {
      entries.push({
        email: p.email.toLowerCase(),
        imageUrl: p.photoUrl,
        source: "google_directory",
      });
    }
  }
  // orgDomain gates contact-source rows to the org's own domain — a user's
  // personal contacts can't poison the org-shared cache for external emails.
  await upsertPeopleImages(orgId, entries, { orgDomain });
  // Stamp the org even when nothing was upserted: the cron's weekly gate reads
  // this stamp, and an org with no photos would otherwise look never-imported
  // and refresh on every tick.
  await markPeopleImagesRefreshed(orgId);
}

/**
 * Whether the Gravatar probe may run: only when the operator set `ARCTIC_GRAVATAR=on`. Off by default because each
 * probe sends a hash of a person's email address to Gravatar, a third party, and a fresh install sends nothing out
 * unless its operator turns it on (README "What an install sends out").
 */
export function gravatarEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.ARCTIC_GRAVATAR?.trim().toLowerCase() === "on";
}

/** MD5 hex digest of a normalized email — the key Gravatar uses. */
export function gravatarUrl(email: string): string {
  const hash = createHash("md5").update(email.trim().toLowerCase()).digest("hex");
  // d=404 makes gravatar 404 rather than serving a stock placeholder when the
  // email isn't registered — that's what lets us fall through to initials.
  return `https://gravatar.com/avatar/${hash}?d=404&s=96`;
}

/** HEAD-probe the gravatar URL with a 2s timeout. */
export async function gravatarExists(email: string): Promise<boolean> {
  const url = gravatarUrl(email);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2_000);
  try {
    const resp = await fetch(url, { method: "HEAD", signal: controller.signal });
    return resp.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolve an image URL for an email in one org, in cascade order:
 *   1. users.image  (case-insensitive email match, org-scoped)
 *   2. people_images cache (org-scoped)
 *   3. Gravatar (public, HEAD-probed with 2s timeout), only while ARCTIC_GRAVATAR=on
 *   4. null      (caller renders initials)
 */
export async function resolveImageForEmail(
  orgId: string,
  email: string
): Promise<{ url: string; source: ImageSource } | null> {
  const e = email.trim().toLowerCase();
  if (!e || !e.includes("@")) return null;

  const db = getDb();
  if (db) {
    // 1) users.image, filtered by org so cross-tenant photos never leak.
    const [userRow] = await db<{ image: string }[]>`
      select image from users
       where org_id = ${orgId} and lower(email) = ${e}
         and image is not null and image <> ''
       limit 1`;
    // Defense-in-depth: even for users.image, refuse to redirect the browser
    // to an untrusted URL. SSO providers usually return googleusercontent.com,
    // but if any future auth adapter puts a data: / javascript: / attacker URL
    // there we'd 302 to it. Belt-and-braces: the upsert path drops those, but
    // users.image comes from auth adapters we don't own.
    if (userRow?.image && isSafeImageUrl(userRow.image)) {
      return { url: userRow.image, source: "users" };
    }

    // 2) people_images cache. The upsert path already gates on isSafeImageUrl
    // so this check is redundant today; keeping it means a manual admin write
    // (`update people_images set image_url = 'https://evil/...'`) can't sneak
    // past.
    const [cacheRow] = await db<{ image_url: string; source: ImageSource }[]>`
      select image_url, source from people_images
       where org_id = ${orgId} and email = ${e}
       limit 1`;
    if (cacheRow && isStorableImage(cacheRow.image_url, cacheRow.source)) {
      return { url: cacheRow.image_url, source: cacheRow.source };
    }
  }

  // 3) Gravatar HEAD probe. The URL comes from gravatarUrl() which is a
  // hard-coded https://gravatar.com/avatar/... shape, so it's intrinsically
  // safe — but we still run it through the allowlist for consistency.
  if (gravatarEnabled() && (await gravatarExists(e))) {
    const url = gravatarUrl(e);
    if (isSafeImageUrl(url)) return { url, source: "gravatar" };
  }

  // 4) miss.
  return null;
}
