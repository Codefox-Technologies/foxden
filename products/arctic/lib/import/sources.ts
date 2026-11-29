/**
 * What a pasted link or a file name stands for. Pure: the browser and the
 * server both read it, so nothing here touches the network or the disk.
 *
 * Only hosts we know how to read are named. Any other https host is a direct
 * link, and the download itself refuses private addresses and web pages.
 */

export type ClassifiedImportUrl =
  | { type: "drive-file"; fileId: string }
  | { type: "drive-folder"; folderId: string }
  | { type: "youtube"; videoId: string; url: string }
  | { type: "youtube-playlist"; listId: string; url: string }
  | { type: "hosted"; site: "vimeo" | "loom"; id: string; url: string }
  | { type: "direct"; url: string }
  | { type: "invalid"; error: string };

const invalid = (error: string): ClassifiedImportUrl => ({ type: "invalid", error });

const DRIVE_ID = /^[A-Za-z0-9_-]+$/;
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_LIST = /^[A-Za-z0-9_-]+$/;
const DIGITS = /^\d+$/;
const LOOM_ID = /^[A-Za-z0-9]+$/;

const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]);

const youtube = (id: string): ClassifiedImportUrl =>
  YOUTUBE_ID.test(id) ? { type: "youtube", videoId: id, url: `https://www.youtube.com/watch?v=${id}` } : invalid("That YouTube link is not a video.");

function classifyDrive(u: URL): ClassifiedImportUrl {
  const parts = u.pathname.split("/").filter(Boolean);
  const idOf = (v: string | null | undefined): string | null => (v && DRIVE_ID.test(v) ? v : null);
  // /drive/folders/<id>, /drive/u/<n>/folders/<id>, /drive/mobile/folders/<id>
  if (parts[0] === "drive") {
    const at = parts.indexOf("folders");
    const folder = at >= 0 ? idOf(parts[at + 1]) : null;
    if (folder) return { type: "drive-folder", folderId: folder };
  }
  if (parts[0] === "file") {
    // /file/d/<id>/..., and /file/u/<n>/d/<id>/...
    const at = parts.indexOf("d");
    const file = at > 0 ? idOf(parts[at + 1]) : null;
    if (file) return { type: "drive-file", fileId: file };
  }
  if (parts[0] === "open" || parts[0] === "uc") {
    const file = idOf(u.searchParams.get("id"));
    if (file) return { type: "drive-file", fileId: file };
  }
  return invalid("That Google Drive link is not a file or a folder.");
}

export function classifyImportUrl(raw: string): ClassifiedImportUrl {
  const text = (raw ?? "").trim();
  if (!text) return invalid("Paste a link.");
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return invalid("That does not look like a link.");
  }
  if (u.protocol === "http:") return invalid("Use an https link.");
  if (u.protocol !== "https:") return invalid("Only http and https links can be imported.");
  if (u.username || u.password) return invalid("Remove the sign-in details from that link.");
  const host = u.hostname.toLowerCase();

  if (host === "drive.google.com") return classifyDrive(u);
  if (host === "docs.google.com") return invalid("That is a Google document, not an audio or video file.");

  if (YOUTUBE_HOSTS.has(host)) {
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts[0] === "watch") {
      const v = u.searchParams.get("v");
      if (v) return youtube(v);
    }
    if (parts[0] === "playlist") {
      const list = u.searchParams.get("list");
      if (list && YOUTUBE_LIST.test(list)) {
        return { type: "youtube-playlist", listId: list, url: `https://www.youtube.com/playlist?list=${list}` };
      }
    }
    if ((parts[0] === "shorts" || parts[0] === "live" || parts[0] === "embed") && parts[1]) return youtube(parts[1]);
    return invalid("That YouTube link is not a video or a playlist.");
  }
  if (host === "youtu.be") {
    const id = u.pathname.split("/").filter(Boolean)[0];
    return id ? youtube(id) : invalid("That YouTube link is not a video.");
  }

  if (host === "vimeo.com" || host === "www.vimeo.com" || host === "player.vimeo.com") {
    const parts = u.pathname.split("/").filter(Boolean);
    const id = host === "player.vimeo.com" ? (parts[0] === "video" ? parts[1] : undefined) : parts[0];
    if (id && DIGITS.test(id)) return { type: "hosted", site: "vimeo", id, url: `https://vimeo.com/${id}` };
    return invalid("That Vimeo link is not a video.");
  }

  if (host === "loom.com" || host === "www.loom.com") {
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts[0] === "share" && parts[1] && LOOM_ID.test(parts[1])) {
      return { type: "hosted", site: "loom", id: parts[1], url: `https://www.loom.com/share/${parts[1]}` };
    }
    return invalid("That Loom link is not a video.");
  }

  if (host === "dropbox.com" || host.endsWith(".dropbox.com")) {
    u.searchParams.set("dl", "1");
  }
  return { type: "direct", url: u.toString() };
}

/** The dedupe key of a link: the same recording gives the same key. */
export function linkSourceKey(c: Extract<ClassifiedImportUrl, { type: "youtube" | "hosted" | "direct" }>): string {
  if (c.type === "youtube") return `youtube:${c.videoId}`;
  if (c.type === "hosted") return `${c.site}:${c.id}`;
  const u = new URL(c.url);
  u.hash = "";
  u.hostname = u.hostname.toLowerCase();
  return `link:${u.toString()}`;
}

export function driveSourceKey(fileId: string): string {
  return `drive:${fileId}`;
}

export function uploadSourceKey(name: string, sizeBytes: number, lastModified?: string): string {
  return `upload:${name}:${sizeBytes}:${lastModified ?? ""}`;
}

/** A file name as a meeting title: the extension and the underscores go. */
export function titleFromFileName(name: string): string {
  const base = (name ?? "").split(/[\\/]/).pop() ?? "";
  const stripped = base.replace(/\.[A-Za-z0-9]{1,5}$/, "").replace(/\s+/g, " ").trim();
  return stripped || "Imported recording";
}

/**
 * Whether a title is one a device or Arctic made up rather than a name a person gave: the browser recorder's
 * "Voice recording, <date>", the empty-name fallback, or a camera or recorder's file name (a generic word, then
 * only digits, dates and punctuation: "VID_20231012_143301", "Recording 12", "2023-10-12 14-33-01"). Such a
 * meeting is renamed from its transcript once it has one, as a bot meeting's "Google Meet meeting" is.
 */
export function isPlaceholderTitle(title: string): boolean {
  const t = (title ?? "").trim();
  if (!t || t === "Imported recording" || /^Voice recording\b/i.test(t)) return true;
  if (/^[\d\s_\-.:()+]+$/.test(t)) return true;
  return /^(vid|video|img|mov|pxl|dsc|dji|gopr|rec|recording|record|audio|voice|voice memo|new recording|untitled|screen recording|screencast|clip|capture|meeting|zoom|gmt)[\s_\-.]*[\d\s_\-.:()+]*$/i.test(t);
}

export function isImportableMime(mime: string): boolean {
  return /^(audio|video)\//i.test((mime ?? "").trim());
}
