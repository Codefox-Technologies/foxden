/**
 * `foxden checkup`'s verdict when the product does not answer (launch test): with the app container
 * stopped, the status rung read "health endpoint not answering" beside a tick, and the verdict line named no product.
 */
import { describe, expect, test } from "bun:test";
import { run } from "../../src/commands/checkup.ts";
import { FakeFs, FakeRunner } from "../support/fake-runner.ts";
import { installedFs } from "../support/ops-box.ts";
import { CAPS_NON_INTERACTIVE } from "../support/init-caps.ts";

async function checkup(served: string | null, checks: unknown[] = [], box: { fs?: FakeFs; runner?: FakeRunner; drill?: number } = {}) {
  const written: string[] = [];
  let drilled = false;
  const code = await run(["--product", "arctic"], {
    env: {},
    caps: CAPS_NON_INTERACTIVE,
    runner: box.runner ?? new FakeRunner([]),
    fs: box.fs ?? installedFs(),
    write: (s) => void written.push(s),
    commands: {
      doctor: async (_args, d) => (d.emit?.({ checks }), checks.length > 0 ? 1 : 0),
      status: async (_args, d) => (d.emit?.({ services: [{ name: "caddy", state: "running", health: null }], version: { served, pinned: "abc123" } }), served === null ? 1 : 0),
      backup: async (_args, d) => ((drilled = true), d.emit?.({ ok: (box.drill ?? 0) === 0 }), box.drill ?? 0),
    },
  });
  return { code, text: written.join(""), drilled };
}

describe("foxden checkup: a product that does not answer", () => {
  test("names the product with a failure mark, and the next step is a restart", async () => {
    const { code, text } = await checkup(null);
    expect(code).toBe(1);
    expect(text).toMatch(/(✗|XX) status: Arctic is not answering/);
    expect(text).toContain("running, but Arctic is not answering");
    expect(text).toContain("→ foxden restart");
    expect(text).not.toContain("health endpoint not answering");
  });

  test("a failed doctor check is a failure mark on the doctor rung, not a tick", async () => {
    const { text } = await checkup(null, [{ id: "health", status: "fail", observed: "GET /api/healthz failed", fix: "foxden logs app" }]);
    expect(text).toMatch(/(✗|XX) doctor: 1 fail/);
    expect(text).not.toMatch(/(✓|OK) doctor: 1 fail/);
  });

  test("a product that answers is fit", async () => {
    const { code, text } = await checkup("abc123");
    expect(code).toBe(0);
    expect(text).toContain("fit");
  });
});

describe("foxden checkup: a fresh product with no backup yet", () => {
  /** Arctic with its backup staged, and `backups` holding `artifacts`. */
  async function staged(artifacts: string[]) {
    const fs = installedFs();
    if (artifacts.length > 0) await fs.mkdir("/opt/recall/backups");
    fs.seed("/opt/recall/deploy/backup.sh", "#!/bin/sh\n", 0o700);
    const listing = artifacts.map((name) => `-rw------- 1 root root 4096 1764100000 ${name}`).join("\n");
    const runner = new FakeRunner([
      { match: (a) => a[0] === "ls", result: { code: 0, stdout: `total 4\n${listing}\n`, stderr: "" } },
      { match: (a) => a[0] === "crontab", result: { code: 0, stdout: "35 1 * * * /opt/recall/deploy/backup.sh\n", stderr: "" } },
      { match: (a) => a[0] === "grep", result: { code: 1, stdout: "", stderr: "" } },
    ]);
    return { fs, runner };
  }

  test("is fit, and says when the first backup runs instead of failing the drill", async () => {
    const { code, text, drilled } = await checkup("abc123", [], { ...(await staged([])), drill: 1 });
    expect(drilled).toBe(false);
    expect(code).toBe(0);
    expect(text).toContain("no backup yet: the first runs tonight at 01:35");
    expect(text).toContain("fit");
    expect(text).not.toContain("restore drill exited");
  });

  test("a drill that fails over an existing backup still warns", async () => {
    const { code, text, drilled } = await checkup("abc123", [], { ...(await staged(["recall-2026-11-26.db.gpg"])), drill: 1 });
    expect(drilled).toBe(true);
    expect(code).toBe(1);
    expect(text).toContain("the restore drill exited 1");
  });
});

describe("foxden checkup on a server with several products and none named", () => {
  test("checks each one, a verdict line each, then the worst as the run's verdict", async () => {
    const fs = installedFs();
    fs.seed("/opt/codefox-crm/.env", "TAG=abc123\n", 0o600);
    const written: string[] = [];
    const code = await run([], {
      env: {},
      caps: CAPS_NON_INTERACTIVE,
      runner: new FakeRunner([]),
      fs,
      write: (s) => void written.push(s),
      commands: {
        doctor: async (_args, d) => (d.emit?.({ checks: [] }), 0),
        // Fennec does not answer; Arctic does.
        status: async (args, d) => {
          const served = args.includes("fennec") ? null : "abc123";
          d.emit?.({ services: [{ name: "app", state: "running", health: null }], version: { served, pinned: "abc123" } });
          return served === null ? 1 : 0;
        },
        backup: async (_args, d) => (d.emit?.({ ok: true }), 0),
      },
    });
    const text = written.join("");
    expect(code).toBe(1);
    expect(text).toMatch(/Arctic\s+fit/);
    expect(text).toMatch(/Fennec\s+running, but Fennec is not answering/);
    expect(text).toContain("→ foxden checkup --product fennec");
  });
});
