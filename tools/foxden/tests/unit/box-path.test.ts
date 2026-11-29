/**
 * `resolveBoxPathAnswers` on its own — the two filesystems a `--host` run has,
 * and which one a path answer meant. The integration half (a whole `init` over
 * `--host`) is in tests/integration/init.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { resolveBoxPathAnswers } from "../../src/commands/init/box-path.ts";
import { STEPS, type InitStep } from "../../src/commands/init/steps.ts";
import { FakeFs } from "../support/fake-runner.ts";

const PASS_STEP = STEPS.find((s) => s.id === "backupPassphraseFile")!;
const DEFAULT = "/etc/foxden/arctic-backup.pass";
const LOCAL = "/Users/mo/keys/backup-passphrase";

function resolve(opts: {
  answers: Record<string, string>;
  box?: Record<string, string>;
  local?: Record<string, string>;
  remote?: boolean;
  steps?: readonly InitStep[];
}) {
  const boxFs = new FakeFs();
  const localFs = new FakeFs();
  for (const [p, c] of Object.entries(opts.box ?? {})) boxFs.seed(p, c, 0o600);
  for (const [p, c] of Object.entries(opts.local ?? {})) localFs.seed(p, c, 0o600);
  return resolveBoxPathAnswers({
    steps: opts.steps ?? [PASS_STEP],
    answers: opts.answers,
    boxFs,
    localFs,
    remote: opts.remote ?? true,
  });
}

describe("resolveBoxPathAnswers", () => {
  test("the step's default is what a copy lands on, and it is a box path", () => {
    expect(PASS_STEP.boxPath).toBe(true);
    expect(PASS_STEP.defaultValue).toBe(DEFAULT);
  });

  test("every boxPath step names a default — there is nowhere else to copy to", () => {
    for (const step of STEPS) {
      if (step.boxPath !== true) continue;
      expect([step.id, step.defaultValue !== undefined]).toEqual([step.id, true]);
    }
  });

  test("a path on the box is used as it stands", async () => {
    const out = await resolve({
      answers: { backupPassphraseFile: "/srv/keys/a.pass" },
      box: { "/srv/keys/a.pass": "x\n" },
    });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.answers.backupPassphraseFile).toBe("/srv/keys/a.pass");
    expect(out.imported).toEqual({});
    expect(out.notes).toEqual([]);
  });

  test("a path only on THIS machine is copied to the default box path", async () => {
    const out = await resolve({
      answers: { backupPassphraseFile: LOCAL },
      local: { [LOCAL]: "escrowed\n" },
    });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.answers.backupPassphraseFile).toBe(DEFAULT);
    expect(out.imported[DEFAULT]).toEqual({ content: "escrowed\n", from: LOCAL });
    expect(out.notes[0]).toContain(LOCAL);
    expect(out.notes[0]).toContain(DEFAULT);
  });

  test("the box wins when the same path exists on both — nothing is copied over it", async () => {
    const out = await resolve({
      answers: { backupPassphraseFile: DEFAULT },
      box: { [DEFAULT]: "the box's\n" },
      local: { [DEFAULT]: "the laptop's\n" },
    });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.imported).toEqual({});
  });

  test("the step's own default is left for init to generate on the box", async () => {
    const out = await resolve({ answers: { backupPassphraseFile: DEFAULT } });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.answers.backupPassphraseFile).toBe(DEFAULT);
    expect(out.imported).toEqual({});
  });

  test("a path on neither side is refused, naming both sides and the way out", async () => {
    const out = await resolve({ answers: { backupPassphraseFile: LOCAL } });
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.message).toContain(LOCAL);
    expect(out.message).toContain("exists on neither machine");
    expect(out.message).toContain("not on this one");
    expect(out.message).toContain(PASS_STEP.flag);
    expect(out.message).toContain(DEFAULT);
  });

  test("a LOCAL run settles nothing — one machine, today's behaviour", async () => {
    const out = await resolve({ answers: { backupPassphraseFile: LOCAL }, remote: false });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.answers.backupPassphraseFile).toBe(LOCAL);
    expect(out.imported).toEqual({});
  });

  test("a blank answer, and a step that is not a path, are both left alone", async () => {
    const out = await resolve({
      answers: { backupPassphraseFile: "", registryUsername: "codefox-bot" },
      steps: [PASS_STEP, STEPS.find((s) => s.id === "registryUsername")!],
    });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.answers).toEqual({ backupPassphraseFile: "", registryUsername: "codefox-bot" });
    expect(out.imported).toEqual({});
  });
});
