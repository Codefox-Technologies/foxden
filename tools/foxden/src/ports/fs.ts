import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { Capabilities } from "../term/capabilities.ts";
import { note } from "../term/json.ts";

export interface FileStat {
  mtimeMs: number;
  /** Full st_mode incl. file-type bits: mask before comparing permissions. */
  mode: number;
  /** Owning uid. `foxden init` refuses a config file read as root unless 0. */
  uid: number;
}

/** Thrown by `readFilePrivate` for a file others can read, write or own. The
 * message is operator-facing: callers print it verbatim. */
export class FilePermissionError extends Error {}

export interface FsPort {
  /** Local client config: refuse symlinks, foreign ownership and writable paths before editing. */
  assertSafeConfig?(path: string): Promise<void>;
  readFile(path: string): Promise<string>;
  /** `readFile`, but only if the file is private to this user (0600-ish, owned
   * by us): `credentials.json` and `connection.json` are written 0600 but were
   * read back unchecked. Optional: an adapter with no ownership semantics
   * omits it and callers fall back to `readFile`. */
  readFilePrivate?(path: string): Promise<string>;
  /** Owned by another user of this machine: neither us nor root, so they could rewrite it at will. Optional:
   * without it nobody's ownership is judged. */
  ownedByOther?(path: string): Promise<boolean>;
  writeFile(path: string, content: string, mode?: number): Promise<void>;
  /** tmp in the same dir + rename, so a crash never leaves a half-written
   * target (required for `.env` and any secret-bearing file). */
  writeFileAtomic(path: string, content: string, mode?: number): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  /** Remove a file; missing is not an error: every caller means "make sure
   * this is gone", and `foxden logout` must succeed either way. */
  unlink(path: string): Promise<void>;
  /** `mode` = the directory's own permission bits, for one that must be private
   * (`~/.config/foxden`); an adapter that cannot set it may ignore it. */
  mkdir(path: string, mode?: number): Promise<void>;
  chmod(path: string, mode: number): Promise<void>;
  stat(path: string): Promise<FileStat>;
  /** The names in a directory, for an ssh `Include` glob. Optional: an adapter
   * without one simply has no globs followed. */
  listDir?(path: string): Promise<string[]>;
  /** A file's raw bytes: the one binary read (`foxden cloud` checks a
   * downloaded archive's SHA-256). Optional: only the local adapter has it. */
  readBytes?(path: string): Promise<Uint8Array>;
  /** `writeFileAtomic` for bytes: the unpacked Terraform binary. Optional, as above. */
  writeBytesAtomic?(path: string, content: Uint8Array, mode?: number): Promise<void>;
  /** Adds `content` to the end of a file, creating it with `mode`: the control service's log, one line a request.
   * Optional: only the local adapter has it, and a caller without it reads and rewrites. */
  appendFile?(path: string, content: string, mode?: number): Promise<void>;
}

export class RealFs implements FsPort {
  async assertSafeConfig(target: string): Promise<void> {
    const me = typeof process.getuid === "function" ? process.getuid() : null;
    let current = path.resolve(target);
    while (true) {
      let s;
      try { s = await fs.lstat(current); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (s && (s.isSymbolicLink() || (current === path.resolve(target) && !s.isFile()) ||
        (me !== null && s.uid !== me && (current === path.resolve(target) || s.uid !== 0)) ||
        ((s.mode & 0o022) !== 0 && !(s.isDirectory() && (s.mode & 0o1000))))) {
        throw new FilePermissionError("Unsafe client config path: symlink, foreign owner, non-file or writable by others. Use a private regular file and directory.");
      }
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  async readFile(target: string): Promise<string> {
    return fs.readFile(target, "utf8");
  }

  async readFilePrivate(target: string): Promise<string> {
    const s = await fs.stat(target);
    if (s.mode & 0o077) {
      throw new FilePermissionError(
        `${target} is readable or writable by other users on this machine (mode ${(s.mode & 0o777).toString(8).padStart(3, "0")}).\n` +
          `  → chmod 600 ${target}`,
      );
    }
    const me = typeof process.getuid === "function" ? process.getuid() : null;
    if (me !== null && s.uid !== me) {
      throw new FilePermissionError(
        `${target} is owned by uid ${s.uid}, not by you (uid ${me}); refusing to read it.\n` +
          `  → remove it and run the command that writes it again, as yourself`,
      );
    }
    return fs.readFile(target, "utf8");
  }

  async ownedByOther(target: string): Promise<boolean> {
    const me = typeof process.getuid === "function" ? process.getuid() : null;
    if (me === null) return false;
    const { uid } = await fs.stat(target);
    return uid !== me && uid !== 0;
  }

  async writeFile(target: string, content: string, mode?: number): Promise<void> {
    await fs.writeFile(target, content, mode === undefined ? undefined : { mode });
  }

  async writeFileAtomic(target: string, content: string | Uint8Array, mode?: number): Promise<void> {
    // Same directory as the target so rename() is same-filesystem (atomic).
    const dir = path.dirname(target);
    const tmp = path.join(dir, `.${path.basename(target)}.${randomBytes(6).toString("hex")}.tmp`);
    await fs.writeFile(tmp, content, mode === undefined ? undefined : { mode });
    // The replaced file keeps its owner, and its mode unless one is asked for, as SshFs's ATOMIC_PROGRAM does. On
    // the box the control service runs this as root, so the temp file was root's 0644 and moving it into place
    // handed the deploy user's .env to root: every deploy then failed to read it ("Connect the products").
    // Not root, chown to another owner is refused and the write goes on as before.
    const old = await fs.stat(target).catch(() => null);
    if (old) {
      await fs.chown(tmp, old.uid, old.gid).catch(() => undefined);
      if (mode === undefined) await fs.chmod(tmp, old.mode & 0o7777);
    }
    await fs.rename(tmp, target);
  }

  async readBytes(target: string): Promise<Uint8Array> {
    return new Uint8Array(await fs.readFile(target));
  }

  async writeBytesAtomic(target: string, content: Uint8Array, mode?: number): Promise<void> {
    await this.writeFileAtomic(target, content, mode);
  }

  async appendFile(target: string, content: string, mode?: number): Promise<void> {
    await fs.appendFile(target, content, mode === undefined ? undefined : { mode });
  }

  async rename(from: string, to: string): Promise<void> {
    await fs.rename(from, to);
  }

  async exists(target: string): Promise<boolean> {
    try {
      await fs.access(target);
      return true;
    } catch {
      return false;
    }
  }

  async unlink(target: string): Promise<void> {
    await fs.rm(target, { force: true });
  }

  async mkdir(target: string, mode?: number): Promise<void> {
    await fs.mkdir(target, mode === undefined ? { recursive: true } : { recursive: true, mode });
    // `mkdir`'s mode applies only to a directory it CREATES, and older foxden
    // left a 0755 `~/.config/foxden`: tighten existing ones too, or the fix
    // reaches new installs only. Best effort: don't fail the write.
    if (mode !== undefined) await fs.chmod(target, mode).catch(() => undefined);
  }

  async chmod(target: string, mode: number): Promise<void> {
    await fs.chmod(target, mode);
  }

  async listDir(target: string): Promise<string[]> {
    return fs.readdir(target);
  }

  async stat(target: string): Promise<FileStat> {
    const s = await fs.stat(target);
    return { mtimeMs: s.mtimeMs, mode: s.mode, uid: s.uid };
  }
}

/** Read one of foxden's own config files, or `null` with the reason on stderr.
 * Callers treat unreadable as "not signed in"/"not connected", but must not
 * silently accept a file others can read or write: a readable token is gone, and
 * a writable `connection.json` chooses which box every bare command operates. */
export async function readPrivateFile(port: FsPort, target: string, caps: Capabilities): Promise<string | null> {
  try {
    return port.readFilePrivate ? await port.readFilePrivate(target) : await port.readFile(target);
  } catch (error) {
    if (error instanceof FilePermissionError) {
      note(`foxden: ${error.message}`, undefined, caps);
      return null;
    }
    throw error;
  }
}
