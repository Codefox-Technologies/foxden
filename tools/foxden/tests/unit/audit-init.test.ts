/** The 2026-09-04 audit's `foxden init` findings, one test per bug, each named for the
 * failure it prevents. No VPS, Docker or network: FakeRunner/FakeFs throughout. */
import { describe, expect, test } from "bun:test";
import {
  buildPlan,
  cronMarkersPresent,
  installCron,
  weeklyDrillCron,
  type ExecContext,
} from "../../src/commands/init/plan.ts";
import { ANSWER_INDEPENDENT_BLOCKING, checkIngressPorts, domainFacts, ingressCaddyIsUp, redactAnswers, run as runInit, withPublicIp } from "../../src/commands/init/apply.ts";
import { checkDns, runChecks } from "../../src/commands/doctor/checks.ts";
import { gatherFacts } from "../../src/commands/doctor/facts.ts";
import { gatherHandover, renderHandover, TLS_WAIT_MS, waitForTls } from "../../src/commands/init/handover.ts";
import { STEPS, stepsForSelection } from "../../src/commands/init/steps.ts";
import { sharedManifest } from "../../src/stack/ingress-topology.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { scriptedAsk } from "../../src/term/ask.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { FakeFs, FakeRunner } from "../support/fake-runner.ts";
import { fakeCtx } from "../support/exec-ctx.ts";
import { captureConsole } from "../support/capture.ts";
import { initBoxScript } from "../support/init-box.ts";
import { FLEET_FACTS as FACTS } from "../support/plan-inputs.ts";
import { plainLines as plain } from "../support/ansi.ts";
import { ok } from "../support/ops-box.ts";

const fennec = loadManifest("fennec");
const management = loadManifest("management");
const pampas = loadManifest("pampas");
const recall = loadManifest("recall");

const caps = resolveCapabilities({ argv: [], env: { NO_COLOR: "1" }, isTTY: true });

/** Everything a command said, all three channels, ANSI stripped — a refusal is
 * on stderr, the report on stdout, and `--help` on `console.log`, so a test
 * that guesses one of the three reads an empty string and passes vacuously.
 * Always restored in a `finally`: a throw with the writes still swapped takes
 * every later failure's message with it. */
async function said<T>(fn: () => Promise<T>): Promise<[T, string]> {
  const cap = captureConsole();
  try {
    return [await fn(), plain([...cap.out, ...cap.err])];
  } finally {
    cap.restore();
  }
}

// 16-HIGH 5 — preflight is blind to the ports the shared ingress needs

describe("preflight sees the ports the shared ingress will bind (audit 16-HIGH 5)", () => {
  const ssRunner = (listening: readonly number[]) =>
    new FakeRunner([
      {
        match: (a) => a[0] === "ss",
        result: ok(
          ["State Recv-Q Send-Q Local Address:Port", ...listening.map((p) => `LISTEN 0 511 0.0.0.0:${p} 0.0.0.0:*`)].join(
            "\n",
          ),
        ),
      },
      { match: () => true, result: ok() },
    ]);

  test("an existing nginx on 80 REFUSES the install — it used to fail at `ingress:up`, after ufw, the staged files and the DATABASE MIGRATION", async () => {
    const r = await checkIngressPorts(ssRunner([80]), [fennec], [], false);
    expect(r).not.toBeNull();
    expect(r!.status).toBe("fail");
    expect(r!.id).toBe("ingress-ports");
    expect(r!.observed).toContain("80");
    expect(r!.fix).toContain("foxden init");
  });

  test("the refusal names the program on 80 when `ss -p` can read it (26 Nov 2026 launch test)", async () => {
    const runner = new FakeRunner([
      { match: (a) => a[0] === "ss" && a[1] === "-tlnp", result: ok('LISTEN 0 511 0.0.0.0:80 0.0.0.0:* users:(("nginx",pid=812,fd=6),("nginx",pid=813,fd=6))') },
      { match: (a) => a[0] === "ss", result: ok("LISTEN 0 511 0.0.0.0:80 0.0.0.0:*") },
      { match: () => true, result: ok() },
    ]);
    const r = await checkIngressPorts(runner, [fennec], [], false);
    expect(r!.observed).toContain("80 (the shared ingress needs it; held by nginx)");
  });

  test("a product's loopback upstream in use by something else is refused too, and named by product", async () => {
    // Fennec publishes 127.0.0.1:3010, covered by no `manifest.ports` row (empty for
    // every shared-ingress product), so doctor's checkPorts never saw it.
    expect(fennec.ingress.mode === "shared" && fennec.ingress.upstreamPort).toBe(3010);
    const r = await checkIngressPorts(ssRunner([3010]), [fennec], [], false);
    expect(r!.status).toBe("fail");
    expect(r!.observed).toContain("3010");
    expect(r!.observed).toContain("Fennec");
  });

  test("a RE-RUN over a live box does not refuse itself: our own caddy owns 80/443 and our own stack owns the upstream", async () => {
    const r = await checkIngressPorts(ssRunner([80, 443, 3010]), [fennec], [`${fennec.stack.name}-app-1`], true);
    expect(r!.status).toBe("pass");
  });

  test("80/443 held while our ingress is NOT running is still a refusal — 'it was there before' is not an exception", async () => {
    const r = await checkIngressPorts(ssRunner([443]), [fennec], [`${fennec.stack.name}-app-1`], false);
    expect(r!.status).toBe("fail");
    expect(r!.observed).toContain("443");
  });

  test("shared Arctic refuses a console port held by another application", async () => {
    const shared = sharedManifest(recall);
    const r = await checkIngressPorts(ssRunner([6080]), [shared, management], [], false);
    expect(r!.status).toBe("fail");
    expect(r!.observed).toContain("6080");
    expect((await checkIngressPorts(ssRunner([6080]), [shared, management], ["codefox-recall-bot-service-1"], false))!.status).toBe("pass");
  });

  test("an Arctic-only plan gets no ingress check at all — it owns 80/443 itself and doctor's checkPorts already asks", async () => {
    expect(await checkIngressPorts(ssRunner([80]), [recall], [], false)).toBeNull();
  });

  test("a free box passes and names the upstreams it checked, so the screen is auditable", async () => {
    const r = await checkIngressPorts(ssRunner([]), [fennec, management], [], false);
    expect(r!.status).toBe("pass");
    expect(r!.observed).toContain("80, 443");
  });

  test("the own-caddy probe is a READ (`ps -q`), so it can never enter the install.sh parity transcript", async () => {
    const runner = new FakeRunner([{ match: () => true, result: ok("cid\n") }]);
    expect(await ingressCaddyIsUp(runner)).toBe(true);
    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0]!.argv).toContain("ps");
    expect(runner.calls[0]!.argv).toContain("-q");
    expect(runner.calls[0]!.argv).not.toContain("up");
  });
});

// 16-HIGH 6 / 16-LOW 14 — the health gate and the hand-over's green https

describe("the hand-over separates the app from its front door (audit 16-HIGH 6)", () => {
  const products = [
    {
      id: "fennec",
      name: "Fennec",
      url: "https://crm.x",
      installDir: "/opt/codefox-crm",
      generatedKeys: [],
      backupPassphraseFile: "/p",
    },
  ];

  test("green loopback + dead https is reported as such — it used to print `healthy` beside a URL it had never fetched", async () => {
    const fetchImpl = (async (url: string | URL) =>
      ({ ok: String(url).startsWith("http://127.0.0.1") }) as Response) as unknown as typeof fetch;

    const handover = await gatherHandover({ products, fs: new FakeFs(), fetchImpl, elapsedMs: 1 });
    expect(handover.products[0]!.healthy).toBe(true);
    expect(handover.products[0]!.tls).toBe(false);

    const text = plain(renderHandover(caps, handover, "box"));
    expect(text).toContain("app healthy");
    expect(text).toContain("Public URL (TLS):");
    expect(text).toContain("https://crm.x did not answer over https");
    // Reported honestly with a next step, never as an install failure.
    expect(text).toContain("The stack is running");
    // It may take another minute, and the reader is told how to look again.
    expect(text).toContain("A certificate can take another minute");
    expect(text).toContain("→ curl -sI https://crm.x");
  });

  test("certificates get a fair wait: every address is asked at once, again until it answers, and progress is heard", async () => {
    const asked: string[] = [];
    // crm answers on its third ask, admin at once.
    const fetchImpl = (async (url: string | URL) => {
      asked.push(String(url));
      return { ok: String(url) !== "https://crm.x" || asked.filter((u) => u === "https://crm.x").length >= 3 } as Response;
    }) as unknown as typeof fetch;
    const slept: number[] = [];
    const heard: string[] = [];
    const answered = await waitForTls(fetchImpl, ["https://crm.x", "https://admin.x"], {
      waitMs: TLS_WAIT_MS,
      sleep: async (ms) => void slept.push(ms),
      onProgress: (n, total) => void heard.push(`${n}/${total}`),
    });
    expect(answered).toEqual([true, true]);
    expect(heard).toEqual(["1/2", "1/2", "2/2"]);
    // admin answered once and is not asked again.
    expect(asked.filter((u) => u === "https://admin.x")).toHaveLength(1);
    expect(slept).toEqual([5_000, 5_000]);
  });

  test("the wait ends after about 90 seconds with what still does not answer", async () => {
    let clock = 0;
    const fetchImpl = (async () => ({ ok: false }) as Response) as unknown as typeof fetch;
    const answered = await waitForTls(fetchImpl, ["https://crm.x"], {
      waitMs: TLS_WAIT_MS,
      now: () => clock,
      sleep: async (ms) => void (clock += ms),
    });
    expect(answered).toEqual([false]);
    expect(clock).toBe(TLS_WAIT_MS);
  });

  test("a fully working install says so on both lines and prints no TLS troubleshooting", async () => {
    const fetchImpl = (async () => ({ ok: true }) as Response) as unknown as typeof fetch;
    const handover = await gatherHandover({ products, fs: new FakeFs(), fetchImpl, elapsedMs: 1 });
    const text = plain(renderHandover(caps, handover, "box"));
    expect(text).toContain("answered over https");
    expect(text).not.toContain("The stack is running");
  });

  test("`probe: false` still probes neither, and the TLS block disappears rather than claiming anything", async () => {
    const fetchImpl = (async () => {
      throw new Error("must not be called");
    }) as unknown as typeof fetch;
    const handover = await gatherHandover({ products, fs: new FakeFs(), fetchImpl, elapsedMs: 1, probe: false });
    expect(handover.products[0]!.tls).toBeNull();
    expect(plain(renderHandover(caps, handover, "box"))).not.toContain("Public URL (TLS):");
  });
});

// 13-F8 — one lucky 200 is not health

describe("the install health gate needs sustained health (audit 13-hostile-sre F8)", () => {
  function gateCtx(sequence: readonly boolean[]): { ctx: ExecContext; calls: () => number } {
    let i = 0;
    const fetchImpl = (async () => {
      const good = sequence[i++] ?? false;
      return { ok: good, json: async () => ({ ok: good, version: "abc1234" }) } as unknown as Response;
    }) as unknown as typeof fetch;
    return { ctx: fakeCtx({}, { fetchImpl }).ctx, calls: () => i };
  }

  const gate = () => buildPlan(recall, { domain: "m.x", adminEmail: "o@x" }, FACTS, { installDir: "/opt/recall", force: false, env: {} }).steps.find((s) => s.id === "health-gate")!;

  test("a service that answers ONCE and dies does not end the poll — it used to, and init printed the hand-over over a dead stack", async () => {
    // One success then nothing, for the whole 40-attempt budget.
    const { ctx } = gateCtx([false, true]);
    await expect(gate().execute(ctx)).rejects.toThrow(/did not report healthy/);
  });

  test("two in a row ends it, and the note says how many in a row it saw", async () => {
    const { ctx, calls } = gateCtx([true, true]);
    const outcome = await gate().execute(ctx);
    expect(outcome.note).toContain("2× in a row");
    expect(calls()).toBe(2);
  });

  test("a MISS RESETS the streak — ok/miss/ok is not two in a row", async () => {
    const { ctx, calls } = gateCtx([true, false, true, true]);
    const outcome = await gate().execute(ctx);
    expect(outcome.note).toContain("healthy");
    expect(calls()).toBe(4);
  });

  test("the review screen promises the same gate it runs — a review built from another source can lie", () => {
    expect(gate().preview.join(" ")).toContain("2× in a row");
  });
});

// 16-HIGH 7 — backups: rclone, the weekly drill, the cron write-back

describe("backups are wired, not just scripted (audit 16-HIGH 7)", () => {
  const plan = buildPlan(recall, { domain: "m.x", adminEmail: "o@x" }, FACTS, {
    installDir: "/opt/recall",
    force: false,
    env: {},
  });

  test("rclone is installed — the off-site cron used to fail nightly on `rclone: command not found`, unwatched", () => {
    const apt = plan.steps.find((s) => s.id === "apt-deps")!;
    expect(apt.preview.join(" ")).toContain("rclone");
  });

  test("the weekly RESTORE DRILL is scheduled, not left to a human typing `foxden backup --verify`", async () => {
    const step = plan.steps.find((s) => s.id === "backup-install")!;
    expect(step.preview.join("\n")).toContain("weekly restore-drill");

    // The passphrase file is already escrowed, so only the cron writes remain.
    const { ctx, mutations } = fakeCtx();
    ctx.exists = async () => true;

    await step.execute(ctx);
    const all = mutations.map((m) => m.stdin ?? "").join("\n");
    expect(all).toContain("/opt/recall/deploy/backup.sh");
    expect(all).toContain("/opt/recall/deploy/restore-verify.sh");
    expect(all).toContain("35 3 * * 0 COMPOSE_DIR=/opt/recall /opt/recall/deploy/restore-verify.sh");
  });

  test("the drill's marker is its OWN script path, so a box installed by an older foxden gains it on re-run", async () => {
    const step = plan.steps.find((s) => s.id === "backup-install")!;
    const { ctx, mutations } = fakeCtx();
    ctx.exists = async () => true;
    // Installed box, nightly backup only: a shared marker would skip both.
    ctx.probe = async () =>
      ok("35 1 * * * /opt/recall/deploy/backup.sh >> /var/log/x.log 2>&1\n35 3 * * 0 /opt/recall/deploy/restore-verify.sh\n");
    await step.execute(ctx);
    expect(mutations.filter((m) => m.stdin !== undefined)).toHaveLength(0);
  });

  test("drill slots are staggered off each product's own nightly slot, and clear of every backup by an hour", () => {
    expect(weeklyDrillCron("15 1 * * *")).toBe("15 3 * * 0");
    expect(weeklyDrillCron("40 1 * * *")).toBe("40 3 * * 0");
    // Four products on one box never collide.
    const slots = [fennec, management, recall, pampas].map((m) => weeklyDrillCron(m.backup.cron));
    expect(new Set(slots).size).toBe(4);
    // Anything not a plain nightly falls back rather than guessing.
    expect(weeklyDrillCron("*/5 * * * *")).toBe("10 3 * * 0");
  });

  test("a crontab that accepts the table and drops it is a FAILED step, not 'cron installed'", async () => {
    let wrote = false;
    const ctx = {
      probe: async () => (wrote ? ok("something else entirely\n") : ok("")),
      mutate: async () => {
        wrote = true;
        return ok();
      },
    } as unknown as ExecContext;
    await expect(installCron(ctx, "/opt/recall/deploy/backup.sh", ["0 1 * * * x"])).rejects.toThrow(
      /exited 0 but the new table does not contain/,
    );
  });

  // 13 F3 residual — the guard that manufactured the double backup

  /** A backup schedule ONLY in `/etc/cron.d` — the field shape the ops runbook
   * documents, invisible to the root crontab; `probe` answers per-argv. */
  function cronDBox(needleLine: string) {
    const calls: string[][] = [];
    let table = ""; // root's own table starts EMPTY
    const ctx = {
      probe: async (argv: string[]) => {
        calls.push(argv);
        if (argv[0] === "crontab") return ok(table);
        if (argv[0] === "grep") return ok(`/etc/cron.d/codefox-crm-backup:${needleLine}\n`);
        return ok("");
      },
      mutate: async (argv: string[], opts?: { stdin?: string }) => {
        calls.push(argv);
        if (argv[0] === "crontab" && argv[1] === "-") table = opts?.stdin ?? "";
        return ok();
      },
    } as unknown as ExecContext;
    return { ctx, calls };
  }

  test("a schedule that lives only in /etc/cron.d is FOUND — `init --resume` must not install a second one", async () => {
    // The guard read `crontab -l` alone, saw an empty table and appended a second
    // nightly backup beside the /etc/cron.d one — the runbook's corruption.
    const script = "/opt/codefox-crm/deploy/backup.sh";
    const { ctx, calls } = cronDBox(`15 1 * * * ${script} >> /var/log/x.log 2>&1`);

    const outcome = await installCron(ctx, script, [`15 1 * * * ${script}`]);

    expect(outcome.changed).toBe(false);
    expect(outcome.note).toContain("/etc/cron.d/codefox-crm-backup");
    expect(calls.some((argv) => argv[0] === "crontab" && argv[1] === "-")).toBe(false);
  });

  test("a COMMENT naming the marker is not a schedule — the weekly drill used to be skipped by the backup line's own comment", async () => {
    // `backup-install` writes `# … restore drill: <drillScript>` with the drill's own
    // marker, so a substring test matched the comment and no box got the drill.
    const drill = "/opt/codefox-crm/deploy/restore-verify.sh";
    const { ctx, calls } = cronDBox(`# nightly encrypted backup (foxden init); restore drill: ${drill}`);

    const outcome = await installCron(ctx, drill, [`15 3 * * 0 ${drill}`]);

    expect(outcome.changed).toBe(true);
    expect(calls.some((argv) => argv[0] === "crontab" && argv[1] === "-")).toBe(true);
  });

  test("the wider read goes through the ONE reader — argv arrays, no shell string", async () => {
    const { ctx, calls } = cronDBox("");
    await installCron(ctx, "/opt/x/deploy/backup.sh", ["0 1 * * * /opt/x/deploy/backup.sh"]);
    const grep = calls.find((argv) => argv[0] === "grep")!;
    expect(grep).toContain("/etc/cron.d");
    expect(grep).toContain("/etc/crontab");
    expect(grep).toContain("/etc/systemd/system");
    // Every element is its own argv word — nothing is a shell string.
    expect(grep.some((word) => /[;&|$`]/.test(word))).toBe(false);
  });

  test("...and the verify does not fire on a box with no crontab at all (`crontab -l` exits 1)", async () => {
    const ctx = {
      probe: async () => ({ code: 1, stdout: "", stderr: "no crontab for root" }),
      mutate: async () => ok(),
    } as unknown as ExecContext;
    await expect(installCron(ctx, "# marker", ["0 1 * * * x"])).resolves.toMatchObject({ changed: true });
  });
});

// 08-H2 residual — the off-site question is manifest-driven

describe("the off-site backup question follows the manifests (audit 08-docs-parity H2)", () => {
  test("every product that DECLARES BACKUP_RCLONE_REMOTE is asked — R5 used to be Arctic-only while the hand-over told all four to set it", () => {
    for (const m of [fennec, management, pampas, recall]) {
      const asked = stepsForSelection([m]).map((s) => s.id);
      expect(asked, `${m.id} declares BACKUP_RCLONE_REMOTE and must be asked`).toContain("backupRcloneRemote");
    }
  });

  test("the gate reads the manifest rather than a product list, so it stays true as manifests change", () => {
    const withoutKey = {
      ...fennec,
      env: fennec.env.filter((r) => r.key !== "BACKUP_RCLONE_REMOTE"),
      unmanaged: fennec.unmanaged.filter((k) => k !== "BACKUP_RCLONE_REMOTE"),
    } as typeof fennec;
    expect(stepsForSelection([withoutKey]).map((s) => s.id)).not.toContain("backupRcloneRemote");
  });

  test("the answer never reaches the resume state file in the clear — an rclone remote can be an inline connection string", () => {
    const step = STEPS.find((s) => s.id === "backupRcloneRemote")!;
    expect(step.secret).toBe(true);
    // §4.5: a secret's flag names a FILE — argv is world-readable in /proc.
    expect(step.flagKind).toBe("file");
    const redacted = redactAnswers({
      domain: "example.com",
      backupRcloneRemote: ":s3,secret_access_key=SUPERSECRET:bucket",
    });
    expect(JSON.stringify(redacted)).not.toContain("SUPERSECRET");
    expect(redacted.domain).toBe("example.com");
  });
});

// 12-copy-errors #18 / #19 / N3 — the two refusals

// 11.9 — the whole interview ran BEFORE preflight, so a blocking failure
// threw away every answer the operator had typed

describe("the box is judged before the operator is asked anything (audit 11.9)", () => {
  /** A box that passes every blocking check, unless `uid` says otherwise. */
  const boxRunner = (uid = "0") => new FakeRunner(initBoxScript({ uid }));
  const reachable = (async (url: string | URL) =>
    ({ ok: true, status: 200, json: async () => ({ ok: true }) }) as unknown as Response) as unknown as typeof fetch;

  /** A terminal for one call: `caps.interactive` decides whether there is an interview
   * to protect, and it is false under `bun test` (neither stream is a TTY). */
  async function onATerminal<T>(fn: () => Promise<T>): Promise<T> {
    const stdin = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    const stdout = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
    Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
    try {
      return await fn();
    } finally {
      // Restore, or REMOVE where there was nothing: a leftover forced `true` makes
      // every later test in the run think it has a terminal.
      if (stdin) Object.defineProperty(process.stdin, "isTTY", stdin);
      else delete (process.stdin as { isTTY?: boolean }).isTTY;
      if (stdout) Object.defineProperty(process.stdout, "isTTY", stdout);
      else delete (process.stdout as { isTTY?: boolean }).isTTY;
    }
  }

  /** The interactive Arctic run on a box whose `id -u` says 1000: what the two
   * tests below read the refusal of. The prerequisites screen sits before
   * preflight, so it is confirmed; nothing else is a question about the box. */
  const refuseAsNonRoot = (extra: Partial<Parameters<typeof runInit>[1]>): Promise<number> =>
    onATerminal(() =>
      runInit(["--products", "recall", "--interactive", "--install-dir", "/opt/recall"], {
        runner: boxRunner("1000"),
        fs: new FakeFs(),
        fetchImpl: reachable,
        env: {},
        ask: scriptedAsk([true]),
        prompt: async () => "x",
        ...extra,
      }),
    );

  test("a box that is not root refuses without the operator answering a single question — the interview used to run first, and all of it was thrown away", async () => {
    const asked: string[] = [];
    const [code, text] = await said(() =>
      refuseAsNonRoot({
        prompt: async (step) => {
          asked.push(step.id);
          return "x";
        },
      }),
    );
    expect(code).toBe(1);
    expect(asked).toEqual([]);
    expect(text).toContain("nothing has been written");
    expect(text).toContain("not running as root");
  });

  test("the refusal names no `dns` row: the operator has not been asked for a domain yet, so there is nothing to judge", async () => {
    const [, text] = await said(() => refuseAsNonRoot({}));
    expect(text).not.toContain("dns:");
    expect(text).toContain("root:");
  });

  test("the box is probed ONCE across both halves — the split is one gather, not a second visit to the box", async () => {
    const fs = new FakeFs();
    fs.seed("/run/secrets/token", "tok\n", 0o600);
    fs.seed("/run/secrets/pass", "pw\n", 0o600);
    const runner = boxRunner();
    const [code] = await said(() =>
      runInit(
        [
          "--non-interactive",
          "--dry-run",
          "--products",
          "recall",
          "--install-dir",
          "/opt/recall",
          "--domain",
          "meet.invalid",
          "--admin-email",
          "ops@example.com",
          "--registry-username",
          "u",
          "--registry-token-file",
          "/run/secrets/token",
          "--basic-auth-user",
          "arctic",
          "--basic-auth-pass-file",
          "/run/secrets/pass",
        ],
        { runner, fs, fetchImpl: reachable, env: {} },
      ),
    );
    // Got all the way past the answer half of preflight to the review screen.
    expect(code).toBe(0);
    // `id -u` is asked once per gatherFacts; two means a second visit after the interview.
    expect(runner.calls.filter((c) => c.argv[0] === "id")).toHaveLength(1);
    expect(runner.calls.filter((c) => c.argv[0] === "nproc").length).toBeLessThanOrEqual(1);
  });

  test("the answer-independent set is derived, not asserted: every blocking check but `dns` answers the same with a domain and without one", async () => {
    const runner = boxRunner();
    const facts = await gatherFacts({ runner, fs: new FakeFs(), manifest: recall, installDir: "/opt/recall", fetchImpl: reachable });
    const blind = runChecks(facts, recall, { noIpLookup: true });
    const answered = runChecks(
      { ...facts, domain: "meet.example.com", dnsA: ["203.0.113.7"] },
      recall,
      { domain: "meet.example.com", noIpLookup: false },
    );
    expect([...ANSWER_INDEPENDENT_BLOCKING].sort()).toEqual([
      "arch-supported",
      "db-major-staged",
      "egress-ghcr",
      "ingress-ports",
      "os-apt",
      "ports-80-443",
      "root",
      "sizing",
      "stack-name",
    ]);
    for (const id of ANSWER_INDEPENDENT_BLOCKING) {
      expect(blind.find((c) => c.id === id), `${id} must not read an answer`).toEqual(answered.find((c) => c.id === id));
    }
    // A real verdict with a domain, the "pass --domain" placeholder without one.
    expect(blind.find((c) => c.id === "dns")!.observed).toContain("no domain to check");
    expect(answered.find((c) => c.id === "dns")!.observed).toContain("meet.example.com");
  });

  test("the answer half touches no runner at all — every command init runs is a question about the box", async () => {
    const runner = boxRunner();
    const base = await gatherFacts({ runner, fs: new FakeFs(), manifest: recall, installDir: "/opt/recall", fetchImpl: reachable });
    const before = runner.calls.length;
    const filled = await domainFacts(base, recall, "meet.invalid");
    expect(runner.calls).toHaveLength(before);
    expect(filled.domain).toBe("meet.invalid");
  });
});

// 11.14 — init passed `noIpLookup: true`, so a NAT mismatch could only warn

describe("init asks the same public-IP question doctor asks (audit 11.14)", () => {
  const factsWith = (dnsA: string[]): Parameters<typeof withPublicIp>[1] =>
    ({ dnsA, interfaceAddrs: ["10.0.0.4"], publicIp: null, lookupPerformed: false }) as Parameters<typeof withPublicIp>[1];

  test("an A record that matches neither an interface nor this box's public IP now FAILS preflight — it used to warn, and init installed onto a domain pointing at somebody else's server", async () => {
    const runner = new FakeRunner([{ match: (a) => a[0] === "curl", result: ok("198.51.100.9\n") }]);
    const facts = await withPublicIp(runner, factsWith(["203.0.113.7"]), "meet.example.com", caps);
    expect(facts.lookupPerformed).toBe(true);
    expect(facts.publicIp).toBe("198.51.100.9");
    const dns = checkDns(facts, { domain: "meet.example.com", noIpLookup: false });
    expect(dns.status).toBe("fail");
  });

  test("a NATed box whose public IP is the A record passes — the lookup exists for exactly this case", async () => {
    const runner = new FakeRunner([{ match: (a) => a[0] === "curl", result: ok("203.0.113.7\n") }]);
    const facts = await withPublicIp(runner, factsWith(["203.0.113.7"]), "meet.example.com", caps);
    const dns = checkDns(facts, { domain: "meet.example.com", noIpLookup: false });
    expect(dns.status).toBe("pass");
    expect(dns.observed).toContain("behind NAT");
  });

  test("an A record this box already carries asks nobody anything — no third-party call is made when none is needed", async () => {
    const runner = new FakeRunner([{ match: () => true, result: ok("must not be called\n") }]);
    const facts = await withPublicIp(runner, factsWith(["10.0.0.4"]), "meet.example.com", caps);
    expect(runner.calls).toEqual([]);
    expect(facts.lookupPerformed).toBe(false);
  });
});

// 11.15 — --resume re-prompts every secret, and --help never said so

// OPEN §3.2 — the review screen's `mutating` marks were computed from a bare
// `crontab -l`, while `installCron` guards on `gatherCronSchedules`: a
// `/etc/cron.d` schedule showed a ✓ "install the cron" step that then did nothing.

describe("the review screen's cron marks read every place a schedule can live (OPEN §3.2)", () => {
  const cronD = (needle: string) => `/etc/cron.d/codefox-recall:17 4 * * * root /opt/recall/scripts/${needle}\n`;

  test("a marker only in /etc/cron.d is present — the bare crontab is empty", async () => {
    const runner = new FakeRunner([
      { match: (a) => a[0] === "crontab", result: { code: 1, stdout: "", stderr: "no crontab for root" } },
      { match: (a) => a[0] === "grep" && a.includes("disk-guard.sh"), result: ok(cronD("disk-guard.sh")) },
      { match: (a) => a[0] === "grep", result: { code: 1, stdout: "", stderr: "" } },
    ]);
    expect(await cronMarkersPresent(runner)).toEqual(["disk-guard.sh"]);
  });

  test("a box with no crontab binary and nothing under /etc/cron.* has no marker, and does not throw", async () => {
    const runner = new FakeRunner([]); // every call unstubbed → throws → swallowed by the gather
    expect(await cronMarkersPresent(runner)).toEqual([]);
  });

  test("the plan reads the gathered set: a disk guard scheduled anywhere is `nothing to do`, not a ✓", () => {
    const step = (present: string[]) =>
      buildPlan(recall, { domain: "m.x", adminEmail: "o@x" }, { ...FACTS, cronMarkersPresent: present }, { installDir: "/opt/recall", force: false, env: {} })
        .steps.find((s) => s.id === "disk-guard")!;
    expect(step([]).mutating).toBe(true);
    expect(step(["disk-guard.sh"]).mutating).toBe(false);
    expect(step(["calendar-sync"]).mutating).toBe(true);
  });
});

// OPEN §3.4 — `doctor --no-ip-lookup` existed; `init` had no way to skip the
// third-party call, so a DNS mismatch failed preflight with no escape hatch.

describe("init --no-ip-lookup skips the public-IP fallback the way doctor's does (OPEN §3.4)", () => {
  const mismatched = (): Parameters<typeof withPublicIp>[1] =>
    ({ dnsA: ["203.0.113.7"], interfaceAddrs: ["10.0.0.4"], publicIp: null, lookupPerformed: false }) as Parameters<typeof withPublicIp>[1];

  test("with the flag, no interface match asks nobody, and the dns check warns rather than fails", async () => {
    const runner = new FakeRunner([{ match: () => true, result: ok("must not be called\n") }]);
    const facts = await withPublicIp(runner, mismatched(), "meet.example.com", caps, { noIpLookup: true });
    expect(runner.calls).toEqual([]);
    expect(facts.lookupPerformed).toBe(false);
    const dns = checkDns(facts, { domain: "meet.example.com", noIpLookup: true });
    expect(dns.status).toBe("warn");
    expect(dns.observed).toContain("--no-ip-lookup");
  });

  test("the flag is one init accepts — a refusal downstream names the product, not an unknown option", async () => {
    const [code, text] = await said(() =>
      runInit(["--no-ip-lookup", "--products", "nosuchproduct"], { runner: new FakeRunner([]), fs: new FakeFs(), env: {} }),
    );
    expect(code).toBe(2);
    expect(text).not.toContain("unknown option");
    expect(text).toContain("nosuchproduct");
  });

});
