import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { openAudit, BOX_AUDIT_DIR } from "../../src/ask/audit.ts";
import { executeAsk, type Dispatched, type RunDeps } from "../../src/ask/execute.ts";
import { rulePlanner, type Planner } from "../../src/ask/planner.ts";
import { ACTION_IDS, ACTIONS, resolveStep, finalArgv, type Resolved } from "../../src/ask/registry.ts";
import { run as runAsk } from "../../src/commands/ask.ts";
import { COMMAND_NAMES, main } from "../../src/main.ts";
import type { Situation } from "../../src/situation.ts";
import { scriptedAsk } from "../../src/term/ask.ts";
import { captureConsole } from "../support/capture.ts";
import { PIPE_CAPS as pipe } from "../support/caps.ts";
import { FakeFs } from "../support/fake-runner.ts";

const FOUND = (value: unknown) => ({ source: "found", from: "a test", value });
const UNKNOWN = { source: "unknown" } as const;

function seen(over: { host?: string | null; installed?: boolean | null; localIsServer?: boolean } = {}): Situation {
  const host = over.host === undefined ? "deploy@box" : over.host;
  const installed = over.installed === undefined ? true : over.installed;
  return {
    machine: { platform: "linux", localIsServer: over.localIsServer ?? false, role: UNKNOWN },
    box: { host, saved: UNKNOWN, known: UNKNOWN },
    cloud: { accounts: UNKNOWN, rented: UNKNOWN },
    install: { installed: installed === null ? UNKNOWN : FOUND(installed), products: UNKNOWN, admin: UNKNOWN, suiteKeys: UNKNOWN },
    signedIn: UNKNOWN,
    aiKey: UNKNOWN,
    verdicts: { doctor: UNKNOWN },
  } as Situation;
}

function ok(step: { action: string; args?: Record<string, unknown> }): Resolved {
  const r = resolveStep(step);
  if (!r.ok) throw new Error(`refused: ${r.why}`);
  return r;
}

describe("the registry builds every argv, and only from validated arguments", () => {
  const table: Array<[string, Record<string, unknown>, string[], string]> = [
    ["status", {}, ["status"], "read"],
    ["status", { product: "fennec" }, ["status", "--product", "fennec"], "read"],
    ["doctor", {}, ["doctor"], "read"],
    ["checkup", {}, ["checkup"], "read"],
    ["list", {}, ["list"], "read"],
    ["logs.errors", {}, ["logs", "--errors"], "read"],
    ["backup.verify", {}, ["backup", "--verify"], "read"],
    ["init.plan", {}, ["init", "--dry-run"], "read"],
    ["init.plan", { products: "fennec, corsac" }, ["init", "--dry-run", "--products", "fennec,corsac"], "read"],
    ["init.apply", { products: "fennec" }, ["init", "--products", "fennec"], "change"],
    ["config.set", { key: "FOXDEN_REGION", value: "eu" }, ["config", "set", "FOXDEN_REGION", "eu"], "change"],
    ["domain.set", { domain: "Example.COM" }, ["domain", "set", "example.com"], "change"],
    ["email.set", { from: "hello@example.com" }, ["email", "set", "--from", "hello@example.com", "--resend-key-file", "<asked>"], "change"],
    ["mcp.install", {}, ["mcp", "install"], "change"],
    ["mcp.install", { client: "codex" }, ["mcp", "install", "--client", "codex"], "change"],
    ["update", {}, ["update"], "change"],
    ["backup", {}, ["backup", "--now"], "change"],
    ["backup.restore", { archive: "backups/fennec-1.gpg", product: "fennec" }, ["backup", "restore", "backups/fennec-1.gpg", "--product", "fennec"], "destructive"],
    ["cloud.create", { products: "fennec" }, ["cloud", "create", "--products", "fennec"], "paid"],
    ["cloud.destroy", { server: "foxden-fennec" }, ["cloud", "destroy", "foxden-fennec"], "destructive"],
    ["fix.run", { check: "mcp-connected", argv: ["mcp", "install"] }, ["mcp", "install"], "change"],
  ];

  test.each(table)("%s %j", (action, args, argv, effect) => {
    const r = ok({ action, args });
    expect(r.argv).toEqual(argv);
    expect(r.effect as string).toBe(effect);
  });

  test("every action id is in the registry and is tested above", () => {
    expect(Object.keys(ACTIONS).sort()).toEqual([...ACTION_IDS].sort());
    const covered = new Set(table.map((t) => t[0]));
    for (const id of ACTION_IDS) expect(covered.has(id)).toBe(true);
  });

  test("a product word is checked against the manifests; a flag, a path or a typo is refused", () => {
    for (const bad of ["--yes", "../etc", "nothing-like-it", "fennec; rm -rf /"]) {
      expect(resolveStep({ action: "status", args: { product: bad } }).ok).toBe(false);
    }
    expect(resolveStep({ action: "init.plan", args: { products: "fennec,nope" } }).ok).toBe(false);
  });

  test("a domain, an enum, a server name and a key are validated; an unknown argument is refused", () => {
    expect(resolveStep({ action: "domain.set", args: { domain: "not a domain" } }).ok).toBe(false);
    expect(resolveStep({ action: "domain.set", args: { domain: "-rf.example.com" } }).ok).toBe(false);
    expect(resolveStep({ action: "domain.set", args: {} }).ok).toBe(false);
    expect(resolveStep({ action: "mcp.install", args: { client: "emacs" } }).ok).toBe(false);
    expect(resolveStep({ action: "cloud.destroy", args: { server: "Bad Name" } }).ok).toBe(false);
    expect(resolveStep({ action: "config.set", args: { key: "lower", value: "x" } }).ok).toBe(false);
    expect(resolveStep({ action: "config.set", args: { key: "FOXDEN_X", value: "--evil" } }).ok).toBe(false);
    expect(resolveStep({ action: "update", args: { yes: "true" } }).ok).toBe(false);
    expect(resolveStep({ action: "rm -rf" }).ok).toBe(false);
    expect(resolveStep({ action: "update", args: { product: 4 } }).ok).toBe(false);
  });

  test("a secret key's value is never planned: it is asked for, and the argv names a file", () => {
    expect(resolveStep({ action: "config.set", args: { key: "RESEND_API_KEY", value: "re_planned" } }).ok).toBe(false);
    const r = ok({ action: "config.set", args: { key: "RESEND_API_KEY" } });
    expect(r.secret).not.toBeNull();
    expect(r.argv).toEqual(["config", "import", "<asked>"]);
    expect(finalArgv(r, "/tmp/x.secret")).toEqual(["config", "import", "/tmp/x.secret"]);
    // A plain key with no value is not a plan either.
    expect(resolveStep({ action: "config.set", args: { key: "FOXDEN_REGION" } }).ok).toBe(false);
  });

  test("fix.run carries only a doctor row's literal argv, re-checked: no retarget, no --yes, no other commands", () => {
    for (const argv of [[], ["restore", "x"], ["cloud", "destroy", "a"], ["config", "--host", "evil"], ["mcp", "install", "--yes"], ["mcp", "a\nb"], "mcp install", [1]]) {
      expect(resolveStep({ action: "fix.run", args: { check: "x", argv } }).ok).toBe(false);
    }
    expect(resolveStep({ action: "fix.run", args: { check: "x" } }).ok).toBe(false);
  });
});

interface Harness {
  deps: RunDeps;
  calls: string[][];
  local: FakeFs;
  box: FakeFs;
  asked: ReturnType<typeof scriptedAsk>;
  audit: () => string[];
}

const HOME = { HOME: "/home/t" };
const NOW = Date.parse("2026-11-09T10:15:30.123Z");

async function harness(
  over: {
    answers?: unknown[];
    reply?: (words: string[], fsSeen: FakeFs) => Dispatched;
    planner?: Planner;
    interactive?: boolean;
    yes?: boolean;
    dryRun?: boolean;
    json?: boolean;
    sit?: Situation;
    onBox?: boolean;
    maxSteps?: number;
    secrets?: string | null;
  } = {},
): Promise<Harness> {
  const local = new FakeFs();
  const box = new FakeFs();
  const calls: string[][] = [];
  const asked = scriptedAsk(over.answers ?? []);
  const audit = over.dryRun ? null : await openAudit({ boxFs: over.onBox === false ? null : box, localFs: local, env: HOME, now: () => NOW });
  const deps: RunDeps = {
    caps: over.yes ? { ...pipe, yes: true } : pipe,
    json: over.json ?? false,
    interactive: over.interactive ?? true,
    dryRun: over.dryRun ?? false,
    ask: asked,
    planner: over.planner ?? rulePlanner,
    situation: over.sit ?? seen(),
    dispatch: async (words) => {
      calls.push(words);
      return over.reply ? over.reply(words, local) : { code: 0, docs: [{ ok: true }] };
    },
    audit,
    target: "deploy@box",
    localFs: local,
    secrets: over.secrets === undefined ? "/home/t/.config/foxden/ask/tmp" : over.secrets,
    now: () => NOW,
    ...(over.maxSteps !== undefined ? { maxSteps: over.maxSteps } : {}),
  };
  const files = () => {
    const fs = over.onBox === false ? local : box;
    const dir = over.onBox === false ? "/home/t/.config/foxden/ask/runs" : BOX_AUDIT_DIR;
    const path = audit?.path;
    void dir;
    return path === undefined ? [] : [fsText(fs, path)];
  };
  return { deps, calls, local, box, asked, audit: () => files().flatMap((t) => t.split("\n").filter((l) => l !== "")) };
}

function fsText(fs: FakeFs, path: string): string {
  // FakeFs.readFile is async; the sync view is the test's own record of what was written.
  return (fs as unknown as { files: Map<string, { content: string }> }).files.get(path)?.content ?? "";
}

async function go(h: Harness, goal: string): Promise<{ code: number; out: string; err: string }> {
  const c = captureConsole({ eol: true });
  try {
    const code = await executeAsk(goal, h.deps);
    return { code, out: c.out.join(""), err: c.err.join("") };
  } finally {
    c.restore();
  }
}

const planOf = (...steps: Array<{ action: string; args?: Record<string, unknown> }>): Planner => {
  let first = true;
  return () => {
    if (!first) return { planner: "rules", intent: "test", steps: [] };
    first = false;
    return { planner: "rules", intent: "test", steps: steps.map((s) => ({ action: s.action as never, args: s.args ?? {}, reason: "because" })) };
  };
};

describe("effect classes gate the run", () => {
  test("read steps run unasked, with --agent and no --yes", async () => {
    const h = await harness({ planner: planOf({ action: "status" }, { action: "checkup" }) });
    const { code } = await go(h, "look");
    expect(code).toBe(0);
    expect(h.calls).toEqual([
      ["status", "--agent"],
      ["checkup", "--agent"],
    ]);
    expect(h.asked.asked).toEqual([]);
  });

  test("changes need one confirmation for all of them, and --yes is passed only after it", async () => {
    const h = await harness({ answers: [true], planner: planOf({ action: "update" }, { action: "mcp.install" }, { action: "status" }) });
    const { code, err } = await go(h, "do things");
    expect(code).toBe(0);
    expect(h.asked.asked).toHaveLength(1);
    expect(h.asked.asked[0]!.message).toContain("2 changes");
    expect(h.calls).toEqual([
      ["update", "--yes", "--agent"],
      ["mcp", "install", "--yes", "--agent"],
      ["status", "--agent"],
    ]);
    expect(err).toContain("change");
    expect(err).toContain("read");
  });

  test("declining the confirmation runs nothing at all", async () => {
    const h = await harness({ answers: [false], planner: planOf({ action: "status" }, { action: "update" }) });
    const { code, err } = await go(h, "update");
    expect(code).toBe(0);
    expect(h.calls).toEqual([]);
    expect(err).toContain("nothing was run");
  });

  test("with nobody to ask and no --yes, a change is refused with needsConfirmation and nothing runs", async () => {
    const h = await harness({ interactive: false, json: true, planner: planOf({ action: "update" }) });
    const c = captureConsole({ eol: true });
    let code: number;
    try {
      code = await executeAsk("update", h.deps);
    } finally {
      c.restore();
    }
    expect(code).toBe(2);
    expect(h.calls).toEqual([]);
    const doc = JSON.parse(c.out.join(""));
    expect(doc).toMatchObject({ ok: false, needsConfirmation: true, goal: "update" });
    expect(doc.plan[0]).toMatchObject({ action: "update", effect: "change" });
  });

  test("--yes is the confirmation given in advance: no question, and the step gets --yes", async () => {
    const h = await harness({ yes: true, interactive: false, planner: planOf({ action: "update" }) });
    const { code } = await go(h, "update");
    expect(code).toBe(0);
    expect(h.asked.asked).toEqual([]);
    expect(h.calls).toEqual([["update", "--yes", "--agent"]]);
  });

  test("a destructive step needs its own typed word; --yes does not give it", async () => {
    const step = { action: "cloud.destroy", args: { server: "foxden-fennec" } };
    const h = await harness({ yes: true, answers: ["foxden-fennec"], planner: planOf(step) });
    expect((await go(h, "give the server back")).code).toBe(0);
    expect(h.asked.asked[0]).toMatchObject({ kind: "text", message: "Type foxden-fennec to run it" });
    expect(h.calls).toEqual([["cloud", "destroy", "foxden-fennec", "--yes", "--agent"]]);

    const wrong = await harness({ yes: true, answers: ["nope"], planner: planOf(step) });
    const r = await go(wrong, "give the server back");
    expect(r.code).toBe(0);
    expect(wrong.calls).toEqual([]);
    expect(r.err).toContain("nothing was run");
  });

  test("a paid step is typed too, and each destructive or paid step asks for itself", async () => {
    const h = await harness({
      answers: ["rent", "fennec"],
      planner: planOf({ action: "cloud.create", args: { products: "fennec" } }, { action: "backup.restore", args: { archive: "backups/fennec-1.gpg", product: "fennec" } }),
    });
    const { code } = await go(h, "rent one and restore");
    expect(code).toBe(0);
    expect(h.asked.asked.map((a) => a.message)).toEqual(["Type rent to run it", "Type fennec to run it"]);
    expect(h.calls.map((c) => c.slice(0, 2))).toEqual([
      ["cloud", "create"],
      ["backup", "restore"],
    ]);
    for (const c of h.calls) expect(c).toContain("--yes");
  });

  test("with no terminal, a destructive or paid step is refused even under --yes", async () => {
    for (const step of [
      { action: "cloud.create", args: { products: "fennec" } },
      { action: "cloud.destroy", args: { server: "foxden-fennec" } },
    ]) {
      const h = await harness({ yes: true, interactive: false, planner: planOf(step) });
      const { code, err } = await go(h, "x");
      expect(code).toBe(2);
      expect(h.calls).toEqual([]);
      expect(err).toContain("nothing here can confirm it by typing");
    }
  });

  test("a bad step in the plan stops everything: none of it runs", async () => {
    const h = await harness({ planner: planOf({ action: "status" }, { action: "rm -rf" }) });
    const { code, err } = await go(h, "x");
    expect(code).toBe(1);
    expect(h.calls).toEqual([]);
    expect(err).toContain("not allowed");
  });

  test("no audit log anywhere means only reads run", async () => {
    const h = await harness({ planner: planOf({ action: "update" }) });
    h.deps.audit = null;
    const { code, err } = await go(h, "update");
    expect(code).toBe(1);
    expect(h.calls).toEqual([]);
    expect(err).toContain("audit log");
    const reads = await harness({ planner: planOf({ action: "status" }) });
    reads.deps.audit = null;
    expect((await go(reads, "status")).code).toBe(0);
  });
});

describe("the audit log and secrets", () => {
  test("one 0600 JSONL file per run, on the box when a box is the target, with goal, planner, plan, argv, code and time", async () => {
    const h = await harness({ yes: true, planner: planOf({ action: "update" }) });
    await go(h, "update everything please");
    const path = h.deps.audit!.path;
    expect(path.startsWith(`${BOX_AUDIT_DIR}/2026-11-09T10-15-30-123Z`)).toBe(true);
    expect(path.endsWith(".jsonl")).toBe(true);
    expect(h.box.modeOf(path)).toBe(0o600);
    expect(h.box.chmodCalls.every((c) => c.mode === 0o600)).toBe(true);
    const entries = h.audit().map((l) => JSON.parse(l));
    expect(entries.map((e) => e.kind)).toEqual(["run", "plan", "consent", "step", "result", "end"]);
    expect(entries[0]).toMatchObject({ goal: "update everything please", planner: "rules", target: "deploy@box" });
    expect(entries[1].steps[0]).toMatchObject({ action: "update", effect: "change", argv: ["update"] });
    expect(entries[3].argv).toEqual(["update", "--yes", "--agent"]);
    expect(entries[4]).toMatchObject({ code: 0, ok: true });
    expect(typeof entries[4].ms).toBe("number");
    expect(entries[0].t).toBe("2026-11-09T10:15:30.123Z");
    // Nothing was put on this machine's disk.
    expect(h.local.atomicWrites).toEqual([]);
  });

  test("with no box, the log is on this machine; a box that refuses the write falls back to it", async () => {
    const local = await harness({ onBox: false, planner: planOf({ action: "status" }) });
    expect(local.deps.audit!.where).toBe("local");
    expect(local.deps.audit!.path).toContain("/home/t/.config/foxden/ask/runs/");
    expect(local.local.modeOf(local.deps.audit!.path)).toBe(0o600);

    const refusing = new FakeFs();
    refusing.writeFileAtomic = async () => {
      throw new Error("permission denied");
    };
    const fs = new FakeFs();
    const log = await openAudit({ boxFs: refusing, localFs: fs, env: HOME, now: () => NOW });
    expect(log!.where).toBe("local");
    expect(await openAudit({ boxFs: null, localFs: fs, env: {}, now: () => NOW })).toBeNull();
  });

  test("two runs in the same millisecond do not overwrite each other", async () => {
    const fs = new FakeFs();
    const a = await openAudit({ boxFs: null, localFs: fs, env: HOME, now: () => NOW });
    const b = await openAudit({ boxFs: null, localFs: fs, env: HOME, now: () => NOW });
    expect(a!.path).not.toBe(b!.path);
  });

  test("a secret is asked for hidden, handed over as a 0600 file, deleted after, and in no argv, plan or log", async () => {
    const secret = "re_SUPERSECRETVALUE0123456789";
    let seenInFile = "";
    let seenMode: number | undefined;
    const h = await harness({
      yes: true,
      planner: planOf({ action: "config.set", args: { key: "RESEND_API_KEY" } }),
      answers: [secret],
      reply: (words, fs) => {
        const file = words[2]!;
        seenInFile = fsText(fs, file);
        seenMode = fs.modeOf(file);
        return { code: 0, docs: [{ ok: true }] };
      },
    });
    const { code, err, out } = await go(h, "set the resend key");
    expect(code).toBe(0);
    expect(h.asked.asked[0]).toMatchObject({ kind: "password" });
    expect(h.calls[0]!.slice(0, 2)).toEqual(["config", "import"]);
    expect(h.calls[0]).toContain("--yes");
    expect(seenInFile).toBe(`RESEND_API_KEY=${JSON.stringify(secret)}\n`);
    expect(seenMode).toBe(0o600);
    expect(h.local.unlinked).toContain(h.calls[0]![2]!);
    for (const text of [h.audit().join("\n"), err, out, JSON.stringify(h.calls)]) expect(text).not.toContain("SUPERSECRET");
  });

  test("a secret with nobody to ask is refused, not guessed", async () => {
    const h = await harness({ yes: true, interactive: false, planner: planOf({ action: "email.set", args: { from: "hello@example.com" } }) });
    const { code, err } = await go(h, "email");
    expect(code).toBe(2);
    expect(h.calls).toEqual([]);
    expect(err).toContain("asked for hidden");
  });

  test("a non-secret config value is blanked in the log; a secret shape typed into the goal is too", async () => {
    const h = await harness({ yes: true, planner: planOf({ action: "config.set", args: { key: "FOXDEN_REGION", value: "private-region-name" } }) });
    await go(h, "set region, my key is sk-live-abcdefghijklmnopqrstuvwxyz and re_abcdefghijklmnop1234");
    const log = h.audit().join("\n");
    expect(log).not.toContain("private-region-name");
    expect(log).not.toContain("sk-live-abcdefghijklmnopqrstuvwxyz");
    expect(log).not.toContain("re_abcdefghijklmnop1234");
    expect(log).toContain("<value>");
    expect(h.calls[0]).toEqual(["config", "set", "FOXDEN_REGION", "private-region-name", "--yes", "--agent"]);
  });

  test("an email secret goes as --resend-key-file <path>, the argv the command already takes", async () => {
    const h = await harness({ yes: true, planner: planOf({ action: "email.set", args: { from: "hello@example.com" } }), answers: ["re_abcdefghijklmnop1234"] });
    await go(h, "email");
    expect(h.calls[0]!.slice(0, 5)).toEqual(["email", "set", "--from", "hello@example.com", "--resend-key-file"]);
    expect(h.calls[0]![5]).toMatch(/\/home\/t\/\.config\/foxden\/ask\/tmp\/.*\.secret$/);
  });
});

describe("the command", () => {
  const dispatchTo = (calls: string[][]) => async (words: string[]) => {
    calls.push(words);
    return 0;
  };

  test("a goal on argv, a dry run: the plan is shown and nothing is dispatched", async () => {
    const calls: string[][] = [];
    const c = captureConsole({ eol: true });
    let code: number;
    try {
      code = await runAsk(["fix", "my", "box", "--dry-run", "--json"], {
        env: HOME,
        caps: pipe,
        situation: async () => seen(),
        dispatch: dispatchTo(calls),
        localFs: new FakeFs(),
        boxFs: new FakeFs(),
        host: "deploy@box",
        now: () => NOW,
      });
    } finally {
      c.restore();
    }
    expect(code).toBe(0);
    expect(calls).toEqual([]);
    expect(JSON.parse(c.out.join(""))).toMatchObject({ goal: "fix my box", target: "deploy@box", dryRun: true });
  });

  test("steps run through dispatch, whose JSON documents are read back; a bad flag and --help are the usual", async () => {
    const calls: string[][] = [];
    const c = captureConsole({ eol: true });
    try {
      const code = await runAsk(["status"], {
        env: HOME,
        caps: pipe,
        situation: async () => seen(),
        // A command writes its document through emitJson; ask reads it back from the capture.
        dispatch: async (words) => {
          calls.push(words);
          const { emitJson } = await import("../../src/term/json.ts");
          emitJson({ ok: true, services: [] });
          return 0;
        },
        localFs: new FakeFs(),
        boxFs: new FakeFs(),
        host: "deploy@box",
        now: () => NOW,
      });
      expect(code).toBe(0);
      expect(calls).toEqual([["status", "--agent"]]);
      // The step's document was captured, not printed.
      expect(c.out.join("")).not.toContain("services");
      expect(await runAsk(["--bogus"], { env: HOME, caps: pipe })).toBe(2);
      expect(await runAsk(["--help"], { env: HOME, caps: pipe })).toBe(0);
      expect(await runAsk(["update"], { env: HOME, caps: pipe, situation: async () => seen(), localFs: new FakeFs(), boxFs: null })).toBe(2);
    } finally {
      c.restore();
    }
    expect(c.out.join("") + c.err.join("")).toContain("usage: foxden ask");
  });

  test("main routes ask with a dispatcher carrying only the box flags, never --yes", async () => {
    expect(COMMAND_NAMES).toContain("ask");
    const seenDeps: { dispatch?: (w: string[]) => Promise<number> }[] = [];
    const ran: string[][] = [];
    const load = async (name: string) => ({
      run: async (args: string[], deps: object) => {
        if (name === "ask") {
          seenDeps.push(deps as never);
          return 0;
        }
        ran.push([name, ...args]);
        return 0;
      },
    });
    const env = { HOME: "/nonexistent-home", XDG_CONFIG_HOME: "/nonexistent-config" };
    expect(await main(["bun", "foxden", "ask", "update", "--host", "deploy@box", "--yes", "--json", "--dry-run"], { load, env })).toBe(0);
    await seenDeps[0]!.dispatch!(["status", "--agent"]);
    const step = ran.find((r) => r[0] === "status")!;
    expect(step).toContain("--host");
    expect(step).toContain("deploy@box");
    expect(step).not.toContain("--yes");
    expect(step).not.toContain("--dry-run");
    // `--agent` is main's shorthand for these three, which a step runs with.
    expect(step).toEqual(expect.arrayContaining(["--json", "--non-interactive", "--quiet"]));
  });

});
