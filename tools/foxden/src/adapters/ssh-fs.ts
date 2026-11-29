/**
 * `FsPort` over a `CommandRunner`: the remote half of the D5 seam. Every
 * operation is one POSIX tool with the path as an ARGUMENT, never spliced into
 * a shell string; the two write paths use a constant `sh -c` program whose
 * positional parameters carry path and mode, so a filename cannot become
 * syntax. Content travels on STDIN, so a `.env` never reaches an argv or a
 * process list. Atomic writes mirror `RealFs` (`mktemp` sibling, chmod,
 * `mv -f`), so a dropped connection leaves a temp file, never half a `.env`.
 * The runner carries the root decision, which is why sudo is unmentioned here.
 */
import type { FileStat, FsPort } from "../ports/fs.ts";
import type { CommandRunner, RunResult } from "../ports/runner.ts";
import { stripEscapes } from "../term/untrusted.ts";

const WRITE_PROGRAM = 'cat > "$1" && chmod "$2" "$1"';
// The replaced file keeps its owner. foxden reaches a non-root box through
// `sudo -n`, so the temp file is root's, and moving it into place handed the
// deploy user's .env to root: every `docker compose` run as that user, and
// `foxden status` itself, then failed to read it (Corsac).
// `stat -c` answers on GNU and busybox alike; where it does not (BSD), the
// write still succeeds, exactly as it did before.
const ATOMIC_PROGRAM =
  'd=$(dirname -- "$1") && t=$(mktemp -- "$d/.foxden.XXXXXX") && cat > "$t" && chmod "$2" "$t" && ' +
  '{ [ ! -e "$1" ] || chown -- "$(stat -c %u:%g -- "$1")" "$t" 2>/dev/null || :; } && mv -f -- "$t" "$1"';

function octal(mode: number): string {
  return mode.toString(8).padStart(4, "0");
}

/** The box's bytes reach the terminal as prose through `runCli`'s last-line
 * catch, so the OSC/CSI filter belongs here, where they are quoted (SB1.4). */
function fail(what: string, path: string, res: RunResult): never {
  throw new Error(`SshFs: ${what} ${path} failed (exit ${res.code}): ${stripEscapes(res.stderr.trim() || res.stdout.trim())}`);
}

export class SshFs implements FsPort {
  constructor(private readonly runner: CommandRunner) {}

  async readFile(path: string): Promise<string> {
    const res = await this.runner.run(["cat", "--", path]);
    if (res.code !== 0) fail("read", path, res);
    return res.stdout;
  }

  async writeFile(path: string, content: string, mode = 0o644): Promise<void> {
    const res = await this.runner.run(["sh", "-c", WRITE_PROGRAM, "sh", path, octal(mode)], { stdin: content });
    if (res.code !== 0) fail("write", path, res);
  }

  async writeFileAtomic(path: string, content: string, mode = 0o644): Promise<void> {
    const res = await this.runner.run(["sh", "-c", ATOMIC_PROGRAM, "sh", path, octal(mode)], { stdin: content });
    if (res.code !== 0) fail("atomic write", path, res);
  }

  async rename(from: string, to: string): Promise<void> {
    const res = await this.runner.run(["mv", "-f", "--", from, to]);
    if (res.code !== 0) fail("rename", from, res);
  }

  /** The one method with no `--`: `test` is not getopt, and `test -e -- /x` is
   * a three-argument test that would report every path missing. Two arguments
   * is POSIX's unambiguous form, so even a path of `-e` is a filename
   * (2026-09-04 audit, 05-safety-secrets §12, which asked for the `--`).
   * `code !== 0` means "not there" only because `SshRunner`'s `unreachable`
   * RunnerError PROPAGATES: folding it into `false` told an operator whose box
   * was down that nothing is installed (audit 9.6). Never add a catch. */
  async exists(path: string): Promise<boolean> {
    const res = await this.runner.run(["test", "-e", path]);
    return res.code === 0;
  }

  /** `rm -f`: a missing path is success (the port's contract), so `logout`
   * works where the file was deleted by hand. */
  async unlink(path: string): Promise<void> {
    const res = await this.runner.run(["rm", "-f", "--", path]);
    if (res.code !== 0) fail("unlink", path, res);
  }

  async mkdir(path: string): Promise<void> {
    const res = await this.runner.run(["mkdir", "-p", "--", path]);
    if (res.code !== 0) fail("mkdir", path, res);
  }

  async chmod(path: string, mode: number): Promise<void> {
    const res = await this.runner.run(["chmod", octal(mode), "--", path]);
    if (res.code !== 0) fail("chmod", path, res);
  }

  /** GNU `stat`: mtime seconds, raw hex mode (file-type bits, as `RealFs`), uid. */
  async stat(path: string): Promise<FileStat> {
    const res = await this.runner.run(["stat", "-c", "%Y %f %u", "--", path]);
    if (res.code !== 0) fail("stat", path, res);
    const [mtime, mode, uid] = res.stdout.trim().split(/\s+/);
    return { mtimeMs: Number(mtime) * 1000, mode: Number.parseInt(mode ?? "0", 16), uid: Number(uid) };
  }
}
