/** The product owner's ruling: a new install starts with automatic updates on. `foxden init` writes
 * `UPDATER_AUTO_UPDATE=1` into the first `.env` it makes for a product, and into no `.env` that exists, so a box
 * installed before keeps its choice and the sidecar's own fallback (packages/updater/config.sh) stays off. Driven
 * through the real `env-seed` step over each product's real example file. */
import "../support/pin-terminal.ts";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, test } from "bun:test";
import { buildPlan, startsAutoUpdating, type InitFacts } from "../../src/commands/init/plan.ts";
import { readEnvValues } from "../../src/env/parse.ts";
import { MANIFEST_IDS, NOT_INSTALLABLE, loadManifest } from "../../src/manifest/load.ts";
import { renderHandover, type Handover } from "../../src/commands/init/handover.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { offlineCtx } from "../support/exec-ctx.ts";
import { FLEET_FACTS as FACTS } from "../support/plan-inputs.ts";
import { ANSWERS as BASE_ANSWERS } from "../support/seed-ops.ts";

const REPO = path.join(import.meta.dir, "../../../..");
const ANSWERS = { ...BASE_ANSWERS, basicAuthUser: "arctic", basicAuthPass: "pw" };
const KEY = "UPDATER_AUTO_UPDATE";
const INSTALLABLE = MANIFEST_IDS.filter((id) => !NOT_INSTALLABLE.includes(id));

/** One product's `env-seed`, on a box with no `.env` for it (`existing` undefined) or over the one it has. */
async function seeded(id: string, opts: { existing?: string; force?: boolean } = {}) {
  const manifest = loadManifest(id);
  const dir = manifest.installDir;
  const example = readFileSync(path.join(REPO, manifest.envExample), "utf8");
  const values = opts.existing === undefined ? {} : Object.fromEntries(readEnvValues(opts.existing));
  const facts: InitFacts = opts.existing === undefined ? FACTS : { ...FACTS, envExists: true, envValues: values };
  const plan = buildPlan(manifest, ANSWERS, facts, { installDir: dir, force: opts.force ?? false, env: {} });
  const step = plan.steps.find((s) => s.id === "env-seed")!;
  const { ctx, files } = offlineCtx({
    [`${dir}/${path.basename(manifest.envExample)}`]: example,
    ...(opts.existing === undefined ? {} : { [`${dir}/.env`]: opts.existing }),
  });
  await step.execute(ctx);
  // A plan made for a new box and resumed runs the step again: the second run must leave what the first wrote.
  const first = files[`${dir}/.env`]!;
  return { step, env: first, value: readEnvValues(first).get(KEY), again: async () => { await step.execute(ctx); return files[`${dir}/.env`]!; } };
}

describe("a new install starts with automatic updates on", () => {
  test("every installable product with a sidecar is given the key, and the plan says so with the way to stop it", async () => {
    const given: string[] = [];
    for (const id of INSTALLABLE) {
      const manifest = loadManifest(id);
      const { step, value } = await seeded(id);
      const said = step.preview.some((line) => line.startsWith("switch automatic updates on:") && line.includes("foxden update --auto off"));
      expect({ id, value, said }).toEqual({ id, value: startsAutoUpdating(manifest) ? "1" : undefined, said: startsAutoUpdating(manifest) });
      if (value === "1") given.push(id);
    }
    // Arctic keeps its own switch in the app (Settings, Updates): its sidecar ignores the key, so init writes none.
    expect(given).not.toContain("recall");
    expect(startsAutoUpdating(loadManifest("recall"))).toBe(false);
    expect(readEnvValues((await seeded("recall")).env).get("ARCTIC_AUTO_UPDATE") ?? "").toBe("");
    // Cape rolls only when someone runs `foxden update` (manualOnly): its sidecar has no image to follow, so init
    // switching it on promised updates that never came.
    expect(given).not.toContain("cape");
    expect(given.sort()).toEqual(INSTALLABLE.filter((id) => id !== "recall" && id !== "cape").sort());
  });

  test("a resumed run over the file it just made keeps the key", async () => {
    const run = await seeded("fennec");
    expect(readEnvValues(await run.again()).get(KEY)).toBe("1");
  });
});

describe("a box installed before keeps its choice", () => {
  const withKey = (example: string, line: string) => `${example.replace(/^#? ?UPDATER_AUTO_UPDATE=.*\n/m, "")}\n${line}`.trimEnd() + "\n";

  test.each([
    ["never set", ""],
    ["blank", "UPDATER_AUTO_UPDATE="],
    ["switched off", "UPDATER_AUTO_UPDATE=0"],
    ["switched on", "UPDATER_AUTO_UPDATE=1"],
  ])("a re-run over an .env where the key is %s writes nothing for it", async (_name, line) => {
    for (const id of ["fennec", "pampas", "cape", "library"]) {
      const example = readFileSync(path.join(REPO, loadManifest(id).envExample), "utf8");
      const existing = withKey(example, line);
      const before = readEnvValues(existing).get(KEY) ?? "";
      const { step, value } = await seeded(id, { existing });
      expect({ id, value: value ?? "" }).toEqual({ id, value: before });
      expect(step.preview.some((l) => l.includes("automatic updates"))).toBe(false);
    }
  });

  test("--force over an .env that exists rewrites its secrets, and still does not switch updates on", async () => {
    const example = readFileSync(path.join(REPO, loadManifest("fennec").envExample), "utf8");
    const { step, value } = await seeded("fennec", { existing: withKey(example, ""), force: true });
    expect(value ?? "").toBe("");
    expect(step.preview.some((l) => l.includes("automatic updates"))).toBe(false);
  });

  test("the sidecar's own reading of a blank key is still off", () => {
    const config = readFileSync(path.join(REPO, "packages/updater/config.sh"), "utf8");
    expect(config).toContain(': "${UPDATER_AUTO_UPDATE:=0}"');
  });
});

describe("the hand-over says which products update themselves", () => {
  const caps = resolveCapabilities({ argv: [], env: { NO_COLOR: "1" }, isTTY: true });
  const product = (id: string, name: string, autoUpdate: boolean): Handover["products"][number] => ({
    id, name, url: `https://${id}.acme.example.com`, installDir: loadManifest(id).installDir, generatedKeys: [], backupCron: "15 1 * * *",
    backupPassphraseFile: `/etc/foxden/${id}-backup.pass`, offsite: null, healthy: true, tls: true,
    signIn: { basicAuthUser: null, adminEmail: "ops@acme.example.com", adminEmailKey: null, sso: "google" }, botIdentityPending: false, autoUpdate,
  });
  const lines = (products: Handover["products"]) => renderHandover(caps, { elapsedMs: 1000, products }, "acme-prod").map((l) => l.trim());

  test("a new install names them and how to stop it; a box from before is still offered the switch", () => {
    const fresh = lines([product("fennec", "Fennec", true), product("pampas", "Pampas", true)]);
    expect(fresh.some((l) => l.startsWith("Updates: automatic for Fennec, Pampas"))).toBe(true);
    expect(fresh).toContain("stop them: foxden update --auto off");
    expect(fresh.some((l) => l.includes("foxden update --auto on"))).toBe(false);

    const before = lines([product("fennec", "Fennec", false)]);
    expect(before.some((l) => l.startsWith("Updates: off for Fennec   turn them on: foxden update --auto on"))).toBe(true);
    expect(before.some((l) => l.includes("automatic for"))).toBe(false);

    // Added to a box that has one from before: each is said as it is.
    const mixed = lines([product("fennec", "Fennec", false), product("pampas", "Pampas", true)]);
    expect(mixed.some((l) => l.startsWith("Updates: automatic for Pampas"))).toBe(true);
    expect(mixed.some((l) => l.startsWith("Updates: off for Fennec   turn them on: foxden update --auto on"))).toBe(true);
  });
});
