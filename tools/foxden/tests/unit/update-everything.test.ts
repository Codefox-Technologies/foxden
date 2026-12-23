/** `foxden update`: everything in one go, after one question. */
import "../support/pin-terminal.ts";
import { expect, test } from "bun:test";
import { updateAll, type UpdateAllInput } from "../../src/commands/update-all.ts";
import { run as update } from "../../src/commands/update.ts";
import { planBoxUpdater } from "../../src/stack/box-updater.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { scriptedAsk } from "../../src/term/ask.ts";
import { captureJson, emitJson } from "../../src/term/json.ts";
import { FakeFs, FakeRunner } from "../support/fake-runner.ts";
import { captured, ok } from "../support/ops-box.ts";
import { PIPE_CAPS, TTY_CAPS } from "../support/caps.ts";

const NEW = "b".repeat(40);
const releases = (tag: string) => new FakeRunner([{ match: (argv) => argv[0] === "curl", result: ok(`[{"tag_name":"${tag}"}]200`) }]);

/** A server with Meetings, Customers and Forms; `newer` have a newer build, and `fails` do not take it. */
function server(opts: { newer: string[]; fails?: string[]; selfCode?: number; release?: string; answer?: boolean } & Partial<UpdateAllInput>) {
  const fs = new FakeFs();
  for (const id of ["recall", "fennec", "pampas"]) fs.seed(`${loadManifest(id).installDir}/.env`, "TAG=\n");
  const did: string[] = [];
  const ask = scriptedAsk([opts.answer ?? true]);
  const input: UpdateAllInput = {
    passThrough: [],
    only: [],
    fs,
    runner: new FakeRunner([]),
    localRunner: releases(opts.release ?? "foxden-v0.0.1"),
    caps: TTY_CAPS,
    json: false,
    dryRun: false,
    skipSelf: false,
    interactive: true,
    ask,
    host: null,
    updateOne: async (args, onOutcome) => {
      const id = args[1]!;
      const newer = opts.newer.includes(id);
      if (args.includes("--dry-run")) emitJson({ product: id, changed: newer, current: "a".repeat(40), target: newer ? NEW : "a".repeat(40) });
      else did.push(`update ${id}`);
      onOutcome?.(newer ? "applied" : "unchanged");
      return !args.includes("--dry-run") && opts.fails?.includes(id) ? 1 : 0;
    },
    updateSelf: async () => (did.push("update foxden"), opts.selfCode ?? 0),
    rerun: async (words) => (did.push(`then foxden ${words.join(" ")}`), 0),
    ...opts,
  };
  return { did, asked: ask.asked, run: () => captured(() => updateAll(input)) };
}

test("one question, whatever the number of apps; only the ones with something newer are touched, and one that fails does not stop the next", async () => {
  const box = server({ newer: ["recall", "pampas"], fails: ["recall"] });
  const { value: code, err } = await box.run();
  expect(box.asked).toHaveLength(1);
  expect(err).toContain("There is a newer version of Meetings and Forms.");
  expect(box.did).toEqual(["update recall", "update pampas"]);
  expect(err).toContain("Meetings did not update");
  expect(code).toBe(1);

  const current = server({ newer: [] });
  expect((await current.run()).err).toContain("Everything is up to date.");
  expect(current.asked).toHaveLength(0);
  const no = server({ newer: ["pampas"], answer: false });
  expect((await no.run()).value).toBe(0);
  expect(no.did).toEqual([]);
});

test("foxden itself goes first, and the new one carries on with the yes already given; when it cannot, no app is touched", async () => {
  const newer = server({ newer: ["pampas"], only: ["pampas"], release: "foxden-v999.0.0" });
  expect((await newer.run()).value).toBe(0);
  expect(newer.did).toEqual(["update foxden", "then foxden update forms --yes --no-self"]);
  const stuck = server({ newer: ["pampas"], release: "foxden-v999.0.0", selfCode: 1 });
  expect((await stuck.run()).value).toBe(1);
  expect(stuck.did).toEqual(["update foxden"]);
});

test("the document is one, and names apps as it always has; with nobody to ask and no --yes nothing starts", async () => {
  const box = server({ newer: ["fennec"], json: true, caps: { ...PIPE_CAPS, json: true, yes: true }, skipSelf: true, interactive: false });
  const [, docs] = await captureJson(box.run);
  expect(docs).toMatchObject([{ ok: true, counts: { updated: 1 }, products: [{ id: "recall", name: "Arctic" }, { id: "fennec", name: "Fennec", status: "updated" }, { id: "pampas" }] }]);
  const pipe = server({ newer: ["fennec"], caps: PIPE_CAPS, interactive: false });
  expect((await pipe.run()).value).toBe(2);
  expect(pipe.did).toEqual([]);
});

test("an app that is current leaves the shared updater on the build another app moved it to", async () => {
  const tag = "a".repeat(40);
  const manifest = loadManifest("pampas");
  const fs = new FakeFs();
  fs.seed(`${manifest.installDir}/.env`, `TAG=${tag}\nPAMPAS_UPDATER_SECRET=${"c".repeat(64)}\nUPDATER_SECRET=${"c".repeat(64)}\n`, 0o600);
  // The updater's own files as the other app's update left them.
  const plan = await planBoxUpdater({ fs, manifest, installDir: manifest.installDir, registry: manifest.images.default, tag: NEW });
  for (const file of plan.files) fs.seed(file.path, file.content, 0o600);
  const runner = new FakeRunner([
    { match: (argv) => argv[1] === "ps" && argv.includes("name=^foxden-updater$"), result: ok(`foxden-updater ${plan.image}\n`) },
    { match: (argv) => argv[0] === "docker", result: ok("") },
  ]);
  const fetchImpl = (async () => ({ ok: true, status: 200, json: async () => ({ ok: true, version: tag }), text: async () => JSON.stringify({ ok: true, version: tag }) })) as unknown as typeof fetch;
  const [code, docs] = await captureJson(() => update(["--product", "pampas", "--tag", tag, "--dry-run", "--json"], { fs, runner, fetchImpl, env: {}, caps: { ...PIPE_CAPS, json: true }, interactive: false }));
  expect(docs).toMatchObject([{ product: "pampas", changed: false }]);
  expect(code).toBe(0);
});
