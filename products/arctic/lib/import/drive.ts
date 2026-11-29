import "server-only";
import { ProviderApiError } from "@codefox/shared/integrations/errors";
import { driveGetFile, driveListFolder, type DriveFile } from "@codefox/shared/integrations/google-api";
import { OAuthNeedsReconnectError, freshAccessToken } from "@codefox/shared/integrations/oauth";
import { grantedFeatures } from "@codefox/shared/integrations/scopes";
import { calendarOAuthConfigured, refreshGoogleAccessToken } from "../calendar";
import {
  getDriveConnection,
  markDriveNeedsReconnect,
  updateDriveAccessToken,
  type DriveConnection,
} from "../db";
import { isImportableMime } from "./sources";

/**
 * The Google Drive grant behind the import and the reads it allows. Tokens come
 * from the person's own `drive_connections` row (never the calendar's), Drive
 * is only ever called through the shared `google-api` client, and a failure is
 * decided from its `ProviderApiError.kind`.
 */

export const DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder";
export const DRIVE_SHORTCUT_MIME = "application/vnd.google-apps.shortcut";
/** Folders below the pasted one that a walk enters. */
export const DRIVE_MAX_DEPTH = 10;

export const DRIVE_CONNECT_FIRST = "Connect Google Drive first.";
export const DRIVE_RECONNECT = "Google Drive needs to be connected again.";

/** The person has no working Drive grant. `needsReconnect` is set when there was one and Google refused it. */
export class DriveNotConnectedError extends Error {
  constructor(readonly needsReconnect = false) {
    super(needsReconnect ? DRIVE_RECONNECT : DRIVE_CONNECT_FIRST);
    this.name = "DriveNotConnectedError";
  }
}

/** A Drive file that cannot be imported, with why. `kind` lets a caller treat a folder as one. */
export class DriveFileError extends Error {
  constructor(
    message: string,
    readonly kind: "folder" | "not_media" | "unreadable",
  ) {
    super(message);
    this.name = "DriveFileError";
  }
}

/** Arctic has a Google client, so Drive can be offered at all. */
export function driveConfigured(): boolean {
  return calendarOAuthConfigured();
}

/** The grant holds the Drive import scope: a consent without it (a box that unticked it) is not a grant. */
export function driveHasScope(conn: Pick<DriveConnection, "grantedScopes">): boolean {
  return grantedFeatures("google", conn.grantedScopes).includes("driveImport");
}

/** A usable access token for this person's Drive grant, refreshed and saved when stale. */
export async function driveAccessToken(userId: string): Promise<string> {
  const conn = await getDriveConnection(userId);
  if (!conn || !driveHasScope(conn)) throw new DriveNotConnectedError();
  try {
    return await freshAccessToken(
      (refreshToken) => refreshGoogleAccessToken(refreshToken),
      {
        accessToken: conn.accessToken,
        tokenExpiry: conn.tokenExpiry,
        refreshToken: conn.refreshToken,
        needsReconnect: Boolean(conn.needsReconnectAt),
      },
      {
        saveRefreshed: (t) => updateDriveAccessToken(userId, t.accessToken, t.tokenExpiry, t.refreshToken),
        markNeedsReconnect: async () => {
          await markDriveNeedsReconnect(userId);
          console.warn(`[import] Google refused the Drive refresh token for user=${userId}; marked needs_reconnect`);
        },
      },
    );
  } catch (err) {
    if (err instanceof OAuthNeedsReconnectError) throw new DriveNotConnectedError(true);
    throw err;
  }
}

/** What a failed Drive call says to the person, and whether the same call is worth trying again. */
export function driveFailure(err: unknown): { message: string; retryable: boolean } {
  if (err instanceof DriveNotConnectedError) return { message: err.message, retryable: false };
  if (err instanceof DriveFileError) return { message: err.message, retryable: false };
  if (err instanceof ProviderApiError) {
    switch (err.kind) {
      case "auth_revoked":
        return { message: DRIVE_RECONNECT, retryable: false };
      case "forbidden":
      case "not_found":
        return { message: "That Drive file was not found, or your Google account cannot open it.", retryable: false };
      case "invalid":
        return { message: "That is not a Google Drive link we can read.", retryable: false };
      case "rate_limited":
        return { message: "Google Drive is busy right now. Try again in a few minutes.", retryable: true };
      default:
        return { message: "Google Drive did not answer. Try again in a moment.", retryable: true };
    }
  }
  return { message: "Google Drive could not be read. Try again in a moment.", retryable: true };
}

/**
 * One Drive file as an import would read it: a shortcut is followed to its
 * target, and the result must be audio or video. A folder is a `DriveFileError`
 * of kind `folder`, so the caller can expand it instead.
 */
export async function resolveDriveFile(token: string, fileId: string, opts: { signal?: AbortSignal } = {}): Promise<DriveFile> {
  let file = await driveGetFile(token, fileId, opts);
  if (file.mimeType === DRIVE_SHORTCUT_MIME && file.shortcutTargetId) {
    file = await driveGetFile(token, file.shortcutTargetId, opts);
  }
  if (file.mimeType === DRIVE_FOLDER_MIME) throw new DriveFileError("That Drive link is a folder.", "folder");
  if (!isImportableMime(file.mimeType)) {
    throw new DriveFileError(`"${file.name}" is not an audio or video file.`, "not_media");
  }
  return file;
}

export interface DriveFolderMedia {
  files: { file: DriveFile; folder: string }[];
  /** More recordings than `max` were in the folder; the rest were left out. */
  truncated: boolean;
  /** The pasted folder's own name. */
  name: string;
}

/**
 * Every audio and video file under a folder, found breadth-first through its
 * pages and sub-folders (to `DRIVE_MAX_DEPTH`), each id once, stopping at `max`.
 * A shortcut counts as what it points to.
 */
export async function listDriveFolderMedia(
  token: string,
  folderId: string,
  opts: { max: number; signal?: AbortSignal },
): Promise<DriveFolderMedia> {
  const root = await driveGetFile(token, folderId, { signal: opts.signal });
  const rootId = root.mimeType === DRIVE_SHORTCUT_MIME && root.shortcutTargetId ? root.shortcutTargetId : root.id;
  const rootFile = rootId === root.id ? root : await driveGetFile(token, rootId, { signal: opts.signal });
  if (rootFile.mimeType !== DRIVE_FOLDER_MIME) {
    throw new DriveFileError("That Drive link is not a folder.", "unreadable");
  }
  const seen = new Set<string>([rootFile.id]);
  const queue: { id: string; name: string; depth: number }[] = [{ id: rootFile.id, name: rootFile.name, depth: 0 }];
  const out: DriveFolderMedia["files"] = [];
  let truncated = false;

  const enterFolder = (id: string, name: string, depth: number) => {
    if (depth > DRIVE_MAX_DEPTH || seen.has(id)) return;
    seen.add(id);
    queue.push({ id, name, depth });
  };

  walk: while (queue.length > 0) {
    const here = queue.shift()!;
    let pageToken: string | undefined;
    do {
      const page = await driveListFolder(token, here.id, { pageToken, signal: opts.signal });
      for (const f of page.files) {
        let file = f;
        if (f.mimeType === DRIVE_SHORTCUT_MIME) {
          if (!f.shortcutTargetId) continue;
          if (f.shortcutTargetMimeType === DRIVE_FOLDER_MIME) {
            enterFolder(f.shortcutTargetId, f.name, here.depth + 1);
            continue;
          }
          if (!f.shortcutTargetMimeType || !isImportableMime(f.shortcutTargetMimeType)) continue;
          if (seen.has(f.shortcutTargetId)) continue;
          // A shortcut carries none of its target's size or length: read the target.
          try {
            file = await driveGetFile(token, f.shortcutTargetId, { signal: opts.signal });
          } catch (err) {
            if (opts.signal?.aborted) throw err;
            continue;
          }
        }
        if (file.mimeType === DRIVE_FOLDER_MIME) {
          enterFolder(file.id, file.name, here.depth + 1);
          continue;
        }
        if (!isImportableMime(file.mimeType) || seen.has(file.id)) continue;
        if (out.length >= opts.max) {
          truncated = true;
          break walk;
        }
        seen.add(file.id);
        out.push({ file, folder: here.name });
      }
      pageToken = page.nextPageToken;
    } while (pageToken);
  }
  return { files: out, truncated, name: rootFile.name };
}
