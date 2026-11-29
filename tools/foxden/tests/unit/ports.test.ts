import { describe, expect, test } from "bun:test";
import { LocalRunner, redactArgv } from "../../src/adapters/local-runner.ts";
import { RunnerError } from "../../src/ports/runner.ts";
import { RealFs } from "../../src/ports/fs.ts";

describe("SB1.11 — LocalRunner's own errors never repeat a header", () => {
  test("redactArgv masks the element after --header/-H and any Authorization-shaped element", () => {
    expect(redactArgv(["claude", "mcp", "add", "--header", "Authorization: Bearer pfk_secret", "x"])).toEqual([
      "claude", "mcp", "add", "--header", "••••", "x",
    ]);
    expect(redactArgv(["curl", "-H", "X-Key: pfk_secret"])).toEqual(["curl", "-H", "••••"]);
    expect(redactArgv(["tool", "authorization: basic abc"])).toEqual(["tool", "Authorization: ••••"]);
    expect(redactArgv(["docker", "ps", "--header"])).toEqual(["docker", "ps", "--header"]);
  });

  test("a spawn failure's message and argv carry the mask, not the key", async () => {
    const argv = ["/nonexistent/claude-mcp", "add", "--header", "Authorization: Bearer pfk_secret"];
    let err: RunnerError | null = null;
    try {
      await new LocalRunner(process.env).run(argv);
    } catch (e) {
      err = e as RunnerError;
    }
    expect(err).toBeInstanceOf(RunnerError);
    expect(err!.kind).toBe("spawn");
    expect(err!.message).not.toContain("pfk_secret");
    expect(err!.argv.join(" ")).not.toContain("pfk_secret");
    expect(err!.message).toContain("--header ••••");
  });

  test("a timeout's message and argv carry the mask too", async () => {
    // `exec`, so the kill lands on the sleeper, not a shell whose child holds the pipes.
    const argv = ["/bin/sh", "-c", "exec sleep 5", "sh", "--header", "Authorization: Bearer pfk_secret"];
    let err: RunnerError | null = null;
    try {
      await new LocalRunner(process.env).run(argv, { timeoutMs: 20 });
    } catch (e) {
      err = e as RunnerError;
    }
    expect(err!.kind).toBe("timeout");
    expect(err!.message).not.toContain("pfk_secret");
    expect(err!.argv).not.toContain("Authorization: Bearer pfk_secret");
  });
});

describe("LocalRunner", () => {
  test("a child that exits before reading its stdin is its exit code, never a broken pipe", async () => {
    // What `foxden domain`'s atomic write met in CI: the script failed on its first line, and the 1 MB still being
    // written to it raised EPIPE in place of the exit code that says why.
    const runner = new LocalRunner(process.env);
    const runs = await Promise.all(
      Array.from({ length: 20 }, () => runner.run(["sh", "-c", "echo refused >&2; exit 3"], { stdin: "x".repeat(1 << 20) })),
    );
    for (const res of runs) expect(res).toMatchObject({ code: 3, stderr: "refused\n" });
  });

  test("runs a real trivial command and captures stdout/code", async () => {
    const runner = new LocalRunner(process.env);
    const result = await runner.run(["/bin/echo", "hi"]);
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe("hi");
  });

  test("pipes stdin through to the child", async () => {
    const runner = new LocalRunner(process.env);
    const result = await runner.run(["/bin/cat"], { stdin: "from stdin\n" });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("from stdin\n");
  });

  test("returns a non-zero exit code without throwing", async () => {
    const runner = new LocalRunner(process.env);
    const result = await runner.run(["/bin/sh", "-c", "exit 3"]);
    expect(result.code).toBe(3);
  });

  test("streams a child's output through onOutput as it lands, and still returns the whole", async () => {
    const runner = new LocalRunner(process.env);
    // Three lines, a pause between each, so they cannot arrive as one read.
    const program = [
      "const sleep = (ms) => new Promise((r) => setTimeout(r, ms));",
      "for (const line of ['one', 'two', 'three']) { console.log(line); await sleep(40); }",
      "console.error('warn');",
    ].join("\n");
    const seen: Array<{ chunk: string; stream: string; at: number }> = [];
    const started = Date.now();
    const result = await runner.run([process.execPath, "-e", program], {
      onOutput: (chunk, stream) => seen.push({ chunk, stream, at: Date.now() - started }),
    });
    expect(result.code).toBe(0);
    const out = seen.filter((s) => s.stream === "stdout");
    const err = seen.filter((s) => s.stream === "stderr");
    // Chunks are the child's own bytes: joined, they ARE the returned text.
    expect(out.map((s) => s.chunk).join("")).toBe(result.stdout);
    expect(err.map((s) => s.chunk).join("")).toBe(result.stderr);
    expect(result.stdout).toBe("one\ntwo\nthree\n");
    expect(result.stderr).toBe("warn\n");
    // And mid-run, not once at the end: seen before the child finished its pauses.
    expect(out.length).toBeGreaterThanOrEqual(2);
    expect(out[0]!.chunk).toStartWith("one");
    expect(out[0]!.at).toBeLessThan(out.at(-1)!.at);
  });

  test("a child sees exactly the env the runner was built with — never this process's (plan §10b)", async () => {
    const runner = new LocalRunner({ FOXDEN_PIN: "pinned" });
    const result = await runner.run(["/bin/sh", "-c", 'printf "%s|%s" "$FOXDEN_PIN" "${HOME-unset}"']);
    expect(result).toEqual({ code: 0, stdout: "pinned|unset", stderr: "" });
    // `opts.env` lays over it, and the base is untouched by the overlay.
    const over = await runner.run(["/bin/sh", "-c", 'printf "%s|%s" "$FOXDEN_PIN" "$EXTRA"'], { env: { EXTRA: "x" } });
    expect(over.stdout).toBe("pinned|x");
  });

  test("without onOutput nothing changes: the same text comes back", async () => {
    const runner = new LocalRunner(process.env);
    const result = await runner.run(["/bin/sh", "-c", "printf 'a\\nb\\n'; printf 'e' >&2"]);
    expect(result).toEqual({ code: 0, stdout: "a\nb\n", stderr: "e" });
  });
});

describe("RealFs.writeFileAtomic", () => {
  // On the box the control service writes a product's .env as root: a replaced file must keep the mode (and owner)
  // it had, or the deploy user can no longer read it ("Connect the products").
  test("a replaced file keeps its mode unless a mode is asked for", async () => {
    const { mkdtemp, writeFile, stat, readFile, rm } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = await mkdtemp(join(tmpdir(), "foxden-atomic-"));
    try {
      const target = join(dir, ".env");
      await writeFile(target, "A=1\n", { mode: 0o600 });
      const fs = new RealFs();
      await fs.writeFileAtomic(target, "A=2\n");
      expect((await stat(target)).mode & 0o777).toBe(0o600);
      expect(await readFile(target, "utf8")).toBe("A=2\n");
      await fs.writeFileAtomic(target, "A=3\n", 0o640);
      expect((await stat(target)).mode & 0o777).toBe(0o640);
      const fresh = join(dir, "new.txt");
      await fs.writeFileAtomic(fresh, "x", 0o600);
      expect((await stat(fresh)).mode & 0o777).toBe(0o600);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
