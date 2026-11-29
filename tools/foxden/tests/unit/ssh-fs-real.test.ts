/**
 * `SshFs`'s WRITE paths — what puts a customer's `.env`, secrets and all, on their
 * box. The 2026-09-04 audit measured them at 22% of lines, every write method and
 * `fail()` path uncovered, over values nobody can recover (audit 07, 7.24).
 * Two tiers: a FakeRunner for each method's argv and non-zero-exit behaviour, and a
 * LocalRunner in a `mktemp -d` so ATOMIC_PROGRAM and WRITE_PROGRAM run under a real
 * `/bin/sh`. No ssh, no network — the "remote box" is a temp directory.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, test } from "bun:test";
import { SshFs } from "../../src/adapters/ssh-fs.ts";
import { LocalRunner } from "../../src/adapters/local-runner.ts";
import type { RunOptions, RunResult } from "../../src/ports/runner.ts";
import { FakeRunner } from "../support/fake-runner.ts";
import { ok } from "../support/ops-box.ts";

/**
 * `LocalRunner`, with the two coreutils argvs that are GNU-only spoken in BSD
 * where the local machine is a Mac. `SshFs` targets the box, which is Linux, so
 * its argv stays GNU and the FakeRunner assertions above pin it verbatim on every
 * platform. This shim exists only so the *behavioural* half below — that mkdir,
 * chmod, rename, exists, stat and unlink agree with a real filesystem — runs on
 * the machine the code is written on too, instead of being skipped there.
 *
 *   chmod 0600 -- <p>              BSD chmod is not getopt: `--` is a filename.
 *   stat -c "%Y %f %u" -- <p>      BSD spells the format `-f`, and %Y/%f/%u are
 *                                  %m/%Xp/%u — same three fields, same bases.
 *
 * Nothing else diverges: `cat --`, `mkdir -p --`, `mv -f --`, `rm -f --` and
 * `test -e` are POSIX, and the two `sh -c` programs are plain shell.
 */
class CoreutilsRunner extends LocalRunner {
  override run(argv: string[], opts: RunOptions = {}): Promise<RunResult> {
    if (process.platform !== "linux") {
      if (argv[0] === "chmod" && argv[2] === "--") argv = ["chmod", argv[1]!, argv[3]!];
      if (argv[0] === "stat" && argv[1] === "-c") argv = ["stat", "-f", "%m %Xp %u", argv[4]!];
    }
    return super.run(argv, opts);
  }
}

const anyArgv = (result = ok()) => [{ match: () => true, result }];

describe("SshFs argv — the path is an argument, never syntax", () => {
  test("writeFile runs one constant sh program, with the path and mode as positional parameters", async () => {
    const runner = new FakeRunner(anyArgv());
    await new SshFs(runner).writeFile("/opt/recall/.env", "K=v\n", 0o600);

    const call = runner.calls[0]!;
    expect(call.argv.slice(0, 2)).toEqual(["sh", "-c"]);
    // $1 path, $2 mode: neither is in the program text, so a filename cannot
    // become shell syntax.
    expect(call.argv[2]).toBe('cat > "$1" && chmod "$2" "$1"');
    expect(call.argv.slice(3)).toEqual(["sh", "/opt/recall/.env", "0600"]);
    // The content travels on stdin — never in an argv, never in `ps`.
    expect(call.stdin).toBe("K=v\n");
    expect(call.argv.join(" ")).not.toContain("K=v");
  });

  test("writeFileAtomic writes a sibling temp file and moves it into place", async () => {
    const runner = new FakeRunner(anyArgv());
    await new SshFs(runner).writeFileAtomic("/opt/recall/.env", "K=v\n", 0o600);

    const program = runner.calls[0]!.argv[2]!;
    expect(program).toContain('mktemp -- "$d/.foxden.XXXXXX"');
    expect(program).toContain('mv -f -- "$t" "$1"');
    // chmod BEFORE the move: after it, the .env is briefly world-readable.
    expect(program.indexOf('chmod "$2" "$t"')).toBeLessThan(program.indexOf("mv -f"));
    // The owner is carried across too, before the move: over `sudo -n` the temp
    // file is root's, and a deploy-owned .env must not become root's.
    expect(program).toContain('chown -- "$(stat -c %u:%g -- "$1")" "$t"');
    expect(program.indexOf("chown --")).toBeLessThan(program.indexOf("mv -f"));
    expect(runner.calls[0]!.argv.slice(3)).toEqual(["sh", "/opt/recall/.env", "0600"]);
  });

  test("a path that looks like an option is still a path — every method passes `--`, except test", async () => {
    const runner = new FakeRunner(anyArgv());
    const fs = new SshFs(runner);
    await fs.rename("/tmp/-rf", "/tmp/b");
    await fs.unlink("/tmp/-rf");
    await fs.mkdir("/tmp/-rf");
    await fs.chmod("/tmp/-rf", 0o700);

    expect(runner.calls.map((c) => c.argv)).toEqual([
      ["mv", "-f", "--", "/tmp/-rf", "/tmp/b"],
      ["rm", "-f", "--", "/tmp/-rf"],
      ["mkdir", "-p", "--", "/tmp/-rf"],
      ["chmod", "0700", "--", "/tmp/-rf"],
    ]);
  });

  test("mode is octal, four digits, not the decimal a JS number would print", async () => {
    // `chmod 384` (0o600 in decimal) is a real command and a disaster; padding
    // matters too — `chmod 40`/`0040` differ.
    const runner = new FakeRunner(anyArgv());
    await new SshFs(runner).chmod("/x", 0o40);
    expect(runner.calls[0]!.argv[1]).toBe("0040");
  });

  test.each([
    ["write", (fs: SshFs) => fs.writeFile("/x", "c"), "SshFs: write /x failed (exit 1)"],
    ["atomic write", (fs: SshFs) => fs.writeFileAtomic("/x", "c"), "SshFs: atomic write /x failed (exit 1)"],
    ["rename", (fs: SshFs) => fs.rename("/x", "/y"), "SshFs: rename /x failed (exit 1)"],
    ["unlink", (fs: SshFs) => fs.unlink("/x"), "SshFs: unlink /x failed (exit 1)"],
    ["mkdir", (fs: SshFs) => fs.mkdir("/x"), "SshFs: mkdir /x failed (exit 1)"],
    ["chmod", (fs: SshFs) => fs.chmod("/x", 0o600), "SshFs: chmod /x failed (exit 1)"],
    ["read", (fs: SshFs) => fs.readFile("/x"), "SshFs: read /x failed (exit 1)"],
    ["stat", (fs: SshFs) => fs.stat("/x"), "SshFs: stat /x failed (exit 1)"],
  ] as const)("%s reports the far side's own stderr rather than a bare exit code", async (_name, call, message) => {
    // A silent failure leaves the caller believing the file is on the box; each
    // must throw carrying what the box said ("No space left on device").
    const runner = new FakeRunner(anyArgv({ code: 1, stdout: "", stderr: "No space left on device\n" }));
    const promise = call(new SshFs(runner));
    await expect(promise).rejects.toThrow(message);
    await expect(promise).rejects.toThrow("No space left on device");
  });

  test("a failure with an empty stderr falls back to stdout, so the message is never bare", async () => {
    const runner = new FakeRunner(anyArgv({ code: 2, stdout: "mv: permission denied\n", stderr: "   " }));
    await expect(new SshFs(runner).rename("/x", "/y")).rejects.toThrow("mv: permission denied");
  });

  test("unlink of a missing path succeeds — `rm -f`, the port's contract", async () => {
    // `foxden logout` must still succeed if the credentials file was deleted by hand.
    const runner = new FakeRunner(anyArgv());
    await expect(new SshFs(runner).unlink("/gone")).resolves.toBeUndefined();
  });
});

describe("SshFs against a real /bin/sh (LocalRunner in a temp directory, no ssh)", () => {
  const dirs: string[] = [];
  function box(): string {
    const dir = mkdtempSync(path.join(tmpdir(), "foxden-sshfs-"));
    dirs.push(dir);
    return dir;
  }
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  const fs = () => new SshFs(new CoreutilsRunner(process.env));

  test("writeFileAtomic leaves the file at 0600 and no .foxden.* sibling behind", async () => {
    const dir = box();
    const target = path.join(dir, ".env");

    await fs().writeFileAtomic(target, "AUTH_SECRET=deadbeef\n", 0o600);

    expect(readFileSync(target, "utf8")).toBe("AUTH_SECRET=deadbeef\n");
    expect(statSync(target).mode & 0o777).toBe(0o600);
    // A leftover temp sibling is an unknown copy of the secrets.
    expect(readdirSync(dir).filter((f) => f.startsWith(".foxden."))).toEqual([]);
    expect(readdirSync(dir)).toEqual([".env"]);
  });

  test("an atomic write that cannot even start throws, and writes nothing anywhere", async () => {
    // The box's `.env` holds secrets existing nowhere else and must survive a failed
    // write: a missing target dir breaks `mktemp` first, where writing in place would
    // silently leave a zero-byte `.env`.
    const dir = box();
    const keep = path.join(dir, ".env");
    writeFileSync(keep, "AUTH_SECRET=original\n", { mode: 0o600 });

    await expect(fs().writeFileAtomic(path.join(dir, "missing/.env"), "replacement\n", 0o600)).rejects.toThrow(
      "SshFs: atomic write",
    );

    expect(readFileSync(keep, "utf8")).toBe("AUTH_SECRET=original\n");
    expect(readdirSync(dir)).toEqual([".env"]);
  });

  // As root the bits below deny nothing: the write succeeds and the test asserts
  // the opposite of what it says.
  const asRoot = typeof process.getuid === "function" && process.getuid() === 0;
  test.skipIf(asRoot)("a mid-write failure leaves the original .env exactly as it was", async () => {
    const dir = box();
    const target = path.join(dir, ".env");
    writeFileSync(target, "AUTH_SECRET=original\n", { mode: 0o600 });

    // What a full disk or a dropped connection does: the move never happens.
    chmodSync(dir, 0o500);
    try {
      await expect(fs().writeFileAtomic(target, "AUTH_SECRET=replacement\n", 0o600)).rejects.toThrow(
        "SshFs: atomic write",
      );
    } finally {
      chmodSync(dir, 0o700);
    }

    expect(readFileSync(target, "utf8")).toBe("AUTH_SECRET=original\n");
    expect(statSync(target).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir).filter((f) => f.startsWith(".foxden."))).toEqual([]);
  });

  test("writeFile overwrites in place and applies the mode it was given", async () => {
    const dir = box();
    const target = path.join(dir, "conf");
    await fs().writeFile(target, "one\n", 0o644);
    await fs().writeFile(target, "two\n", 0o600);

    expect(readFileSync(target, "utf8")).toBe("two\n");
    expect(statSync(target).mode & 0o777).toBe(0o600);
  });

  test("a filename full of shell metacharacters is a filename, not a command", async () => {
    const dir = box();
    // Spliced into the program text this runs `touch pwned`; it is a positional.
    const nasty = path.join(dir, "$(touch pwned); rm -rf . #");
    await fs().writeFileAtomic(nasty, "safe\n", 0o600);

    expect(readFileSync(nasty, "utf8")).toBe("safe\n");
    expect(readdirSync(dir).sort()).toEqual(["$(touch pwned); rm -rf . #"]);
  });

  // Runs everywhere: `CoreutilsRunner` speaks the two GNU-only argvs in BSD on a
  // Mac, so the box's own argv (asserted verbatim by the FakeRunner block above)
  // stays GNU while this half still measures a real filesystem where the code is
  // written. It was skipped off Linux, which is why nothing here was exercised on
  // the machine that most often changes it.
  test("mkdir -p, chmod, rename, exists, stat and unlink all agree with the filesystem", async () => {
    const dir = box();
    const nested = path.join(dir, "a/b/c");
    await fs().mkdir(nested);
    expect(statSync(nested).isDirectory()).toBe(true);

    const file = path.join(nested, "f");
    await fs().writeFile(file, "x\n", 0o644);
    await fs().chmod(file, 0o600);
    expect(statSync(file).mode & 0o777).toBe(0o600);

    const stat = await fs().stat(file);
    expect(stat.mode & 0o777).toBe(0o600);
    expect(stat.uid).toBe(statSync(file).uid);

    const moved = path.join(nested, "g");
    await fs().rename(file, moved);
    expect(await fs().exists(file)).toBe(false);
    expect(await fs().exists(moved)).toBe(true);

    await fs().unlink(moved);
    expect(await fs().exists(moved)).toBe(false);
  });

  test("readFile returns the bytes; a missing file throws rather than returning empty", async () => {
    const dir = box();
    const file = path.join(dir, "f");
    writeFileSync(file, "hello\n");
    expect(await fs().readFile(file)).toBe("hello\n");
    await expect(fs().readFile(path.join(dir, "nope"))).rejects.toThrow("SshFs: read");
  });
});
