import { describe, expect, test } from "bun:test";
import { run, type StatusDeps } from "../../src/commands/status.ts";
import { FakeFs, FakeRunner, type ScriptEntry } from "../support/fake-runner.ts";
import { RunnerError, type CommandRunner } from "../../src/ports/runner.ts";
import { captured, COMPOSE_ARGV, INSTALL_DIR, installedFs, ok, SGR } from "../support/ops-box.ts";

// recall.yaml: installDir /opt/recall, composeFiles [docker-compose.yml], profiles [tls, updater].
const DF = "Filesystem  Size  Used Avail Use% Mounted on\n/dev/sda1    40G   12G   26G  32% /opt/recall\n";
const df = (stdout = DF, dir = INSTALL_DIR): ScriptEntry => ({ match: ["df", "-h", dir], result: ok(stdout) });
const crontab = (stdout: string): ScriptEntry => ({ match: ["crontab", "-l"], result: ok(stdout) });
const RECALL_CRON = crontab("35 1 * * * root /opt/recall/deploy/backup.sh\n");
const psJson = (services: unknown, argv = COMPOSE_ARGV): ScriptEntry => ({
  match: [...argv, "ps", "--format", "json"],
  result: ok(typeof services === "string" ? services : JSON.stringify(services)),
});

function fakeFetch(version: string | null): typeof fetch {
  return (async () => ({ ok: true, json: async () => ({ ok: true, db: true, version }) }) as unknown as Response) as unknown as typeof fetch;
}

const UP = (name: string) => ({ Service: name, State: "running", Health: "healthy", Status: "Up 2 hours (healthy)" });
const EXITED = (name: string) => ({ Service: name, State: "exited", Health: "", Status: "Exited (1)" });
const UNHEALTHY_BOT = { Service: "bot-service", State: "running", Health: "unhealthy", Status: "Up 10 minutes (unhealthy)" };

/** One `status` run with both streams captured: `lines` is stdout's lines with colour stripped; under
 * `--json` stdout is only documents, parsed into `docs`. Defaults to an installed recall box. */
async function status(argv: string[], script: ScriptEntry[] | CommandRunner, deps: Partial<StatusDeps> = {}) {
  const runner = Array.isArray(script) ? new FakeRunner(script) : script;
  const { value: code, out, err } = await captured(() =>
    run(argv, { env: {}, runner, fs: installedFs(), fetchImpl: fakeFetch(null), ...deps }),
  );
  const docs = argv.includes("--json") ? out.split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { code, out, err, lines: out.replace(SGR, "").split("\n"), docs, doc: docs[0], runner: runner as FakeRunner };
}

/** Recall with `services` up and `served` answering health; the backup cron installed unless `cron: false`. */
const recall = (opts: { services: unknown[]; served: string | null; cron?: boolean; df?: ScriptEntry }) =>
  status([], [psJson(opts.services), opts.df ?? df(), opts.cron === false ? crontab("0 0 * * * root /usr/bin/true\n") : RECALL_CRON], {
    fetchImpl: fakeFetch(opts.served),
  });

describe("foxden status", () => {
  test("status reads the external proxy topology without adding TLS", async () => {
    const { code, runner } = await status([], [psJson([UP("app")]), df(), RECALL_CRON], {
      fs: installedFs("COMPOSE_PROFILES=updater\n"),
    });
    expect(code).toBe(0);
    const call = runner.calls.find((c) => c.argv.includes("compose"));
    expect(call?.env).toEqual({ COMPOSE_PROFILES: "updater" });
  });

  test("running healthy box: exit 0, human output lists every service and the in-sync version", async () => {
    const fs = installedFs();
    await fs.mkdir(`${INSTALL_DIR}/backups`);
    const { code, out } = await status(
      ["--verbose"],
      [
        psJson([UP("app"), { Service: "caddy", State: "running", Health: "", Status: "Up 2 hours" }]),
        df(),
        RECALL_CRON,
        { match: ["ls", "-t", `${INSTALL_DIR}/backups`], result: ok("recall-2026-09-01.db.gz\nrecall-2026-08-31.db.gz\n") },
      ],
      { fs, fetchImpl: fakeFetch("abc123") },
    );
    expect(code).toBe(0);
    for (const said of ["app", "caddy", "abc123"]) expect(out).toContain(said);
    expect(out).not.toMatch(/⚠|!!/);
  });

  test("partially unhealthy + version mismatch: exit 1, warn symbols present", async () => {
    // served version ("def456") differs from the pinned TAG ("abc123"); ps answers NDJSON.
    const ndjson = [UP("app"), UNHEALTHY_BOT].map((s) => JSON.stringify(s)).join("\n");
    const { code, out } = await status([], [psJson(ndjson), df(), crontab("0 0 * * * root /usr/bin/true\n")], { fetchImpl: fakeFetch("def456") });
    expect(code).toBe(1);
    expect(out).toMatch(/⚠|!!/);
  });

  test("recall keeps the strict pin: TAG in .env still warns and exits 1 on mismatch", async () => {
    const { code, out } = await recall({ services: [UP("app")], served: "def456" });
    expect(code).toBe(1);
    expect(out).toMatch(/⚠|!!/);
  });

  test.each([
    ["one service down names it, with the ✗ glyph and the degraded word", [UP("app"), EXITED("caddy")], "abc123", "✗ degraded: caddy is exited (1 of 2 services)"],
    ["more than one service down counts the others", [EXITED("app"), EXITED("caddy"), EXITED("updater")], "abc123", "✗ degraded: app and 2 others are not running"],
    ["an unhealthy service outranks version drift", [UP("app"), UNHEALTHY_BOT], "def456", "⚠ degraded: bot-service is unhealthy (1 of 2 services)"],
    ["version drift with every service up", [UP("app"), UP("caddy")], "def456", "⚠ degraded: serving def456, pinned abc123"],
    ["a silent health endpoint names the product instead of <unknown>", [UP("app")], null, "✗ degraded: Arctic is not answering"],
  ] as [string, unknown[], string | null, string][])("verdict: %s", async (_case, services, served, verdict) => {
    const { code, lines } = await recall({ services, served });
    expect(code).toBe(1);
    expect(lines[0]).toBe(verdict);
  });

  // Launch test: with the app container stopped, status said "served <unknown>, but .env pins …" and sent
  // the operator to `foxden update`. A stopped container is not in `compose ps`; the health address is what tells.
  test("a product that does not answer: restart is the next step, not an update", async () => {
    const { out } = await recall({ services: [UP("caddy")], served: null });
    expect(out).toContain("✗ Arctic is not answering on its health address");
    expect(out).toContain("Next: foxden restart, then foxden logs");
    expect(out).not.toContain("<unknown>");
    expect(out).not.toContain("foxden update");
  });

  test("not installed (no .env, no compose file): exit 3 with the init instruction", async () => {
    const { code, err, runner } = await status([], [], { fs: new FakeFs() });
    expect(code).toBe(3);
    // Rewritten (audit 12 §H1): the message names the product and the file it looked for and carries the `→` affordance, the shape `restart` and `config` already used.
    expect(err).toContain("foxden status: Arctic is not installed on this box; there is no /opt/recall/.env.");
    expect(err).toContain("→ foxden init --products arctic");
    expect(runner.calls).toHaveLength(0);
  });

  // Audit 03 §7: the document said `{installed: false}` and nothing more, so a wrapper branching on `ok` read `undefined`, not false, on exit 3.
  test("not installed, --json: an explicit ok:false, not a missing field", async () => {
    const { code, doc } = await status(["--json"], [], { fs: new FakeFs() });
    expect(code).toBe(3);
    expect(doc.ok).toBe(false);
    expect(doc.installed).toBe(false);
    expect(doc.error).toContain("not installed");
  });

  test("--json emits one document on stdout with the documented shape", async () => {
    const { code, docs, doc } = await status(["--json"], [psJson([UP("app")]), df(), RECALL_CRON], { fetchImpl: fakeFetch("abc123") });
    expect(code).toBe(0);
    expect(docs).toHaveLength(1);
    expect(doc.installed).toBe(true);
    expect(Array.isArray(doc.services)).toBe(true);
    expect(doc.services[0]).toMatchObject({ name: "app", state: "running", health: "healthy" });
    expect(doc.version).toEqual({ served: "abc123", pinned: "abc123", inSync: true });
    expect(typeof doc.disk).toBe("object");
    // `ageHours` is what `foxden-admin fleet status` reads ("backed up when"); `latestArtifact` is absent when nothing was found.
    expect(doc.backup).toEqual({ scheduled: true, ageHours: null });
    // The same `setting` enum `update --auto status` reports, plus `seedOnly`:
    // Arctic's .env key only seeds a switch the app then owns. With no updater
    // secret, nothing was asked of the sidecar.
    expect(doc.autoUpdate).toMatchObject({ setting: "off", seedOnly: true, armed: null, lastState: null, lastTag: null, finishedAt: null });
    // The verdict is a human-path line only: the document keeps exactly these keys (beside `v` and `ok`).
    expect(doc.ok).toBe(true);
    expect(Object.keys(doc)).toEqual(["v", "ok", "installed", "services", "version", "disk", "backup", "autoUpdate"]);
  });
});

describe("foxden status: an unpinned box (no TAG, or TAG=latest)", () => {
  // fennec.yaml: installDir /opt/codefox-crm, composeFiles [docker-compose.deploy.yml], profiles [].
  const CRM_DIR = "/opt/codefox-crm";
  const CRM_ARGV = ["docker", "compose", "--project-directory", CRM_DIR, "-f", `${CRM_DIR}/docker-compose.deploy.yml`];
  const SHA = "8f3a0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a70";
  const CRM_DF = df("Filesystem  Size  Used Avail Use% Mounted on\n/dev/sda1    40G   12G   26G  32% /\n", CRM_DIR);

  // No TAG line: fennec's deploy passes TAG per invocation, never via .env.
  function crmFs(env = "STACK_NAME=codefox-crm\nAPP_SECRET=x\n"): FakeFs {
    const fs = new FakeFs();
    fs.seed(`${CRM_DIR}/.env`, env);
    fs.seed(`${CRM_DIR}/docker-compose.deploy.yml`, "services: {}\n");
    return fs;
  }
  const crm = (argv: string[], extra: ScriptEntry[] = [], cron = crontab(`15 1 * * * ${CRM_DIR}/deploy/backup.sh\n`), fs = crmFs()) =>
    status(["--product", "fennec", ...argv], [...extra, psJson([UP("app")], CRM_ARGV), CRM_DF, cron], { fs, fetchImpl: fakeFetch(SHA) });

  test("healthy fennec box without TAG: exit 0, one warn row naming the pin as unpinned and foxden update as the fix", async () => {
    const { code, out } = await crm([]);
    expect(code).toBe(0);
    expect(out).toContain("unpinned (latest); foxden update pins a commit");
    expect(out).toContain(SHA);
    expect(out).toMatch(/⚠|!!/);
    expect(out).not.toContain("not tracked");
  });

  test("--json on an unpinned box: pinned null, inSync true, exit 0", async () => {
    const { code, doc } = await crm(["--json"]);
    expect(code).toBe(0);
    expect(doc.version).toEqual({ served: SHA, pinned: null, inSync: true });
  });

  describe("the auto-update line", () => {
    const checkedAt = new Date(Date.now() - 12 * 60_000).toISOString();
    /** `status` over `journal`: the table it printed, and the `--json` document. */
    async function runAuto(journal: object): Promise<{ text: string; doc: { autoUpdate: unknown } }> {
      const exec: ScriptEntry = { match: (a) => a[0] === "docker" && a[1] === "exec", result: ok(JSON.stringify(journal)) };
      const fs = () => crmFs("STACK_NAME=codefox-crm\nAPP_SECRET=x\nUPDATER_SECRET=s3cret\nUPDATER_AUTO_UPDATE=1 # on\n");
      const human = await crm([], [exec], undefined, fs());
      expect(human.code).toBe(0);
      return { text: human.out, doc: (await crm(["--json"], [exec], undefined, fs())).doc };
    }

    test("armed and current: one line in the table, and the block in --json", async () => {
      const { text, doc } = await runAuto({
        state: "succeeded",
        tag: SHA,
        finishedAt: "2026-09-22T03:00:00Z",
        auto: { on: true, checkedAt, latest: SHA, running: SHA, decision: "none", reason: "current" },
      });
      expect(text).toContain("auto: on, checked 12m ago, current");
      expect(doc.autoUpdate).toMatchObject({ setting: "on", armed: true, lastState: "succeeded", lastTag: SHA, finishedAt: "2026-09-22T03:00:00Z" });
    });

    test("on in .env but not armed: a warning naming the reason and doctor", async () => {
      const { text } = await runAuto({ state: "idle", auto: { on: false, reason: "no UPDATER_IMAGE" } });
      expect(text).toContain("auto: on in .env, but the updater has not armed it (no UPDATER_IMAGE); foxden doctor");
    });
  });

  test("another product's backup.sh cron line does not count as this product's", async () => {
    // Only recall's cron is installed: fennec's own backup is missing.
    const { out } = await crm([], [], crontab("35 1 * * * /opt/recall/deploy/backup.sh\n"));
    expect(out).toContain("backup: cron missing");
  });

  test("a schedule living only in /etc/cron.d reads as installed, not as 'cron missing' (audit 13 F3)", async () => {
    // The bug: status read `crontab -l` alone, so a box whose backup runs from
    // /etc/cron.d was told "backup: cron missing" and pointed at `foxden backup`,
    // i.e. at the SECOND schedule that is the documented double-backup corruption.
    const grep: ScriptEntry = { match: (argv) => argv[0] === "grep", result: ok(`/etc/cron.d/codefox-crm-backup:15 1 * * * root ${CRM_DIR}/deploy/backup.sh\n`) };
    const { out } = await crm([], [grep], crontab(""));
    expect(out).toContain("backup: cron installed");
    expect(out).not.toContain("backup: cron missing");
    expect(out).not.toContain("but no backup cron");
  });
});

describe("foxden status: product resolution", () => {
  test("--product pampas checks pampas's install dir, not recall's", async () => {
    // recall is installed, but pampas was asked for. pampas.yaml: installDir /opt/pampas, nothing there, so "not installed".
    const { code, runner } = await status(["--product", "pampas"], []);
    expect(code).toBe(3);
    expect(runner.calls).toHaveLength(0);
  });

  test("an unknown --product exits 2 with the catalog named", async () => {
    const { code, err } = await status(["--product", "nosuch"], [], { fs: new FakeFs() });
    expect(code).toBe(2);
    expect(err).toContain('"nosuch"');
    expect(err).toContain("fennec");
  });
});

describe("foxden status: a box that accepts TCP and stalls (DoS)", () => {
  test("every quick read carries a 30 s timeout: compose ps, df, crontab, ls", async () => {
    const fs = installedFs();
    await fs.mkdir(`${INSTALL_DIR}/backups`);
    const { runner } = await status(
      [],
      [psJson("[]"), df(), RECALL_CRON, { match: ["ls", "-t", `${INSTALL_DIR}/backups`], result: ok("recall-2026-09-01.db.gz\n") }],
      { fs, fetchImpl: fakeFetch("abc123") },
    );
    for (const first of ["docker", "df", "crontab", "ls"]) {
      const call = runner.calls.find((c) => c.argv[0] === first)!;
      expect(call).toBeDefined();
      expect(call.timeoutMs).toBe(30_000);
    }
  });

  test("a stalled compose ps is a refusal naming the command, exit 3, not a hang", async () => {
    const stalled: CommandRunner = {
      async run(argv, opts) {
        // What LocalRunner throws once opts.timeoutMs elapses.
        throw new RunnerError(`timed out after ${opts?.timeoutMs}ms: ${argv.join(" ")}`, argv, "timeout");
      },
    };
    const { code, err } = await status([], stalled, { fetchImpl: fakeFetch("abc123") });
    expect(code).toBe(3);
    expect(err.replace(SGR, "")).toContain("foxden status: timed out after 30000ms");
    expect(err).toContain("docker compose");
  });
});

describe("bare `status` on a box with several products", () => {
  test("reports every installed product (once a refusal asking which) and --json is one document holding each", async () => {
    const fs = installedFs();
    fs.seed("/opt/corsac/.env", "STACK_NAME=corsac\n");
    fs.seed("/opt/corsac/compose.prod.yaml", "services: {}\n");
    const runner: CommandRunner = {
      async run(argv: string[]) {
        if (argv.includes("ps")) return ok(JSON.stringify([UP("app")]));
        if (argv[0] === "df") return ok(DF);
        if (argv[0] === "crontab") return RECALL_CRON.result;
        return { code: 1, stdout: "", stderr: "" };
      },
    };
    const { code, docs } = await status(["--json"], runner, { fs, platform: "linux" });
    expect(docs).toHaveLength(1);
    expect(docs[0].products.map((d: { product: string }) => d.product)).toEqual(["recall", "corsac"]);
    expect(typeof code).toBe("number");
  });

  test("human output: the healthy product is one verdict line, the degraded report starts with its verdict, no pulse in either", async () => {
    const fs = installedFs();
    fs.seed("/opt/corsac/.env", "STACK_NAME=corsac\n");
    fs.seed("/opt/corsac/compose.prod.yaml", "services: {}\n");
    let psCalls = 0;
    const runner: CommandRunner = {
      async run(argv: string[]) {
        if (argv.includes("ps")) return ok(JSON.stringify(++psCalls === 1 ? [UP("app")] : [EXITED("app")]));
        if (argv[0] === "df") return ok(DF);
        if (argv[0] === "crontab") return RECALL_CRON.result;
        return { code: 1, stdout: "", stderr: "" };
      },
    };
    const { code, lines, out, err } = await status([], runner, { fs, platform: "linux", fetchImpl: fakeFetch("abc123") });
    expect(code).toBe(1);
    expect(`${out}${err}`).not.toContain("asking Docker");
    expect(lines.some((l) => /^Arctic: .*healthy/i.test(l))).toBe(true);
    expect(lines[0]).toMatch(/degraded/);
  });
});
