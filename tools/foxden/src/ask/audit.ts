/**
 * The audit log: one JSONL file per `foxden ask` run, mode 0600.
 *
 * `FsPort` has no append, so the whole file is rewritten (atomically) after every entry: a run that dies halfway
 * leaves a file that is complete up to its last step. It lives on the box under `/var/log/foxden/ask/` when a box
 * is the target, so the people who run the box can read what was done to it, and in this machine's state directory
 * otherwise (or when the box refuses the write).
 *
 * What goes in: the goal (secret shapes and long token-like words blanked), the planner kind, the plan, each argv
 * with its exit code and time. What never does: a secret's value (a secret is asked for and handed over as a
 * file, so it is in no argv and no plan), a config value (blanked by the action's own `redact`), and the box's
 * prose beyond one quoted, capped, escape-stripped error line.
 */
import { configHome } from "../auth/credentials.ts";
import type { FsPort } from "../ports/fs.ts";
import { redactShapes } from "../secret-names.ts";
import type { Env } from "../term/capabilities.ts";
import { stripEscapes } from "../term/untrusted.ts";

/** Where a run's log goes on a box. */
export const BOX_AUDIT_DIR = "/var/log/foxden/ask";

/** A line of text from the box or the person, made safe to show and to store: escapes stripped, secret shapes and
 * long token-like words blanked, one line, bounded. */
export function quote(text: string, max = 200): string {
  const oneLine = redactShapes(stripEscapes(text)).replace(/\b[A-Za-z0-9_+/=-]{32,}\b/g, "«redacted»").replace(/\s+/g, " ").trim();
  return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max - 1)}…`;
}

export class AuditLog {
  private readonly lines: string[] = [];

  constructor(
    private readonly fs: FsPort,
    readonly path: string,
    readonly where: "box" | "local",
    private readonly now: () => number,
  ) {}

  /** Adds one entry and rewrites the file. A write that fails throws: the caller decides what that costs. */
  async add(entry: Record<string, unknown>): Promise<void> {
    this.lines.push(JSON.stringify({ t: new Date(this.now()).toISOString(), ...entry }));
    await this.flush();
  }

  async flush(): Promise<void> {
    await this.fs.writeFileAtomic(this.path, this.lines.length === 0 ? "" : `${this.lines.join("\n")}\n`, 0o600);
    // An adapter that cannot set a mode on write is held to it here.
    await this.fs.chmod(this.path, 0o600);
  }
}

export interface AuditPlaces {
  /** The box's disk, when a box is the target. */
  boxFs: FsPort | null;
  /** This machine's disk. */
  localFs: FsPort;
  env: Env;
  now: () => number;
}

/** `2026-11-09T10-15-30-123Z`: sortable, and no colon for a filesystem to object to. */
function stamp(now: number): string {
  return new Date(now).toISOString().replace(/[:.]/g, "-");
}

/** The local directory, or null when this machine has no home to keep one in. */
export function localAuditDir(env: Env): string | null {
  const base = configHome(env);
  return base === null ? null : `${base}/foxden/ask/runs`;
}

/** Where a secret handed to a command is written for the one step that reads it. */
export function secretDir(env: Env): string | null {
  const base = configHome(env);
  return base === null ? null : `${base}/foxden/ask/tmp`;
}

async function tryOpen(fs: FsPort, dir: string, where: "box" | "local", now: () => number): Promise<AuditLog | null> {
  try {
    await fs.mkdir(dir, 0o700);
    let path = `${dir}/${stamp(now())}.jsonl`;
    for (let n = 2; (await fs.exists(path)) && n < 50; n++) path = `${dir}/${stamp(now())}-${n}.jsonl`;
    const log = new AuditLog(fs, path, where, now);
    // An empty file first proves the place is writable before anything runs.
    await log.flush();
    return log;
  } catch {
    return null;
  }
}

/** The box's log if it takes one, else this machine's; null when neither does, and nothing but reads may then run. */
export async function openAudit(places: AuditPlaces): Promise<AuditLog | null> {
  if (places.boxFs !== null) {
    const onBox = await tryOpen(places.boxFs, BOX_AUDIT_DIR, "box", places.now);
    if (onBox !== null) return onBox;
  }
  const dir = localAuditDir(places.env);
  return dir === null ? null : tryOpen(places.localFs, dir, "local", places.now);
}

/** What a run's goal looks like in the log. */
export function loggedGoal(goal: string): string {
  return quote(goal, 300);
}
