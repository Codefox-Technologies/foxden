/** Doctor's `updater-auto` row: `.env` says automatic updates are on — is the sidecar actually doing it? */
import { describe, expect, test } from "bun:test";
import { checkUpdaterAuto } from "../../src/commands/doctor/checks.ts";
import { readUpdaterFacts, type Facts, type UpdaterFacts } from "../../src/commands/doctor/facts.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { FakeRunner } from "../support/fake-runner.ts";

const fennec = loadManifest("fennec");
const TAG = "a".repeat(40);
const OLDER = "b".repeat(40);

function facts(envValues: Record<string, string>, updater: UpdaterFacts | null | undefined): Facts {
  return { envFileExists: true, envValues, ...(updater !== undefined ? { updater } : {}) } as unknown as Facts;
}
const ON = { UPDATER_AUTO_UPDATE: "1", TAG };
const armed = (extra: Partial<NonNullable<UpdaterFacts["journal"]>> = {}): UpdaterFacts => ({
  journal: { state: "succeeded", tag: TAG, auto: { on: true, checkedAt: "2026-09-22T03:00:00Z" }, ...extra },
  imageTag: TAG,
});

describe("updater-auto", () => {
  test("no row for a product without a sidecar, or when nothing was gathered", () => {
    expect(checkUpdaterAuto(facts(ON, armed()), { ...fennec, updater: undefined })).toBeNull();
    expect(checkUpdaterAuto(facts(ON, undefined), fennec)).toBeNull();
  });

  test("off passes, and names the switch", () => {
    const row = checkUpdaterAuto(facts({ UPDATER_AUTO_UPDATE: "0 # off" }, null), fennec)!;
    expect(row.status).toBe("pass");
    expect(row.fix).toContain("foxden update --auto on");
  });

  test("on and armed on the product's build passes", () => {
    const row = checkUpdaterAuto(facts({ ...ON, UPDATER_AUTO_UPDATE: '"1"' }, armed()), fennec)!;
    expect(row).toMatchObject({ id: "updater-auto", status: "pass" });
  });

  test("on, but no answer (or no secret to ask with): warns", () => {
    expect(checkUpdaterAuto(facts(ON, null), fennec)!.status).toBe("warn");
    expect(checkUpdaterAuto(facts(ON, { journal: null, imageTag: null }), fennec)!.observed).toContain("did not answer");
  });

  test("no answer: the fix restarts the updater, since an update never recreates it", () => {
    const row = checkUpdaterAuto(facts(ON, { journal: null, imageTag: null }), fennec)!;
    expect(row.fix).toContain(`foxden restart ${fennec.updater!.container} --product fennec`);
    expect(row.fix).not.toContain("`foxden update`");
  });

  test("on, but the updater predates the loop: warns, → foxden update", () => {
    const row = checkUpdaterAuto(facts(ON, { journal: { state: "idle" }, imageTag: TAG }), fennec)!;
    expect(row.status).toBe("warn");
    expect(row.observed).toContain("predates automatic updates");
    expect(row.fix).toContain("foxden update");
  });

  test("on, but the loop is not armed: warns with the sidecar's reason", () => {
    const row = checkUpdaterAuto(facts(ON, armed({ auto: { on: false, reason: "no UPDATER_IMAGE" } })), fennec)!;
    expect(row.status).toBe("warn");
    expect(row.observed).toContain("(no UPDATER_IMAGE)");
  });

  test("the updater on an older build than the product: warns — updates never move it", () => {
    const row = checkUpdaterAuto(facts(ON, { ...armed(), imageTag: OLDER }), fennec)!;
    expect(row.status).toBe("warn");
    expect(row.observed).toContain("never the updater");
    expect(row.fix).toBe("`foxden update` moves the updater to the product's build");
  });

  test("a failed rollback warns whatever the switch says, Arctic included", () => {
    const journal = { state: "rollback-failed" as const, tag: TAG };
    expect(checkUpdaterAuto(facts({}, { journal, imageTag: null }), fennec)!.status).toBe("warn");
    const arctic = loadManifest("recall");
    expect(checkUpdaterAuto(facts({}, { journal, imageTag: null }), arctic)!.observed).toContain("so did its rollback");
    // Otherwise Arctic has no row: its switch is in the app.
    expect(checkUpdaterAuto(facts(ON, armed()), arctic)).toBeNull();
  });

  test("a rolled-back update warns, switch on or off, naming both builds and the reason", () => {
    const journal = { state: "rolled-back" as const, tag: TAG, prevTag: OLDER, source: "auto" as const, error: "worker never became healthy" };
    for (const env of [{}, ON]) {
      const row = checkUpdaterAuto(facts(env, { ...armed(), journal }), fennec)!;
      expect(row.status).toBe("warn");
      expect(row.observed).toContain(`automatic update to ${TAG.slice(0, 10)} did not go through`);
      expect(row.observed).toContain(`back on ${OLDER.slice(0, 10)}`);
      expect(row.observed).toContain("worker never became healthy");
    }
    expect(checkUpdaterAuto(facts({}, { journal: { state: "failed" as const }, imageTag: null }), fennec)!.status).toBe("warn");
  });

  test("an update refused before anything changed is not waiting for a fixed build", () => {
    const error = "Only 2G is free on this box and the update needs 4G; nothing on this box changed.";
    const journal = { state: "failed" as const, tag: TAG, changed: false, error };
    const row = checkUpdaterAuto(facts(ON, { ...armed(), journal }), fennec)!;
    expect(row.status).toBe("warn");
    expect(row.observed).toContain("did not start, and nothing changed");
    expect(row.observed).toContain("Only 2G is free");
    expect(row.fix).not.toContain("fixed build");
    expect(row.fix).toContain("`foxden update` runs it again");
  });
});

describe("readUpdaterFacts", () => {
  test("no secret: nothing is asked of the box", async () => {
    const runner = new FakeRunner([]);
    expect(await readUpdaterFacts(runner, fennec, {}, 1000)).toBeNull();
    expect(runner.calls).toHaveLength(0);
  });

  test("the journal and the tag of the image the updater runs — a registry port is not a tag", async () => {
    const runner = new FakeRunner([
      {
        match: (a) => a[0] === "docker" && a[1] === "exec",
        result: { code: 0, stdout: JSON.stringify({ state: "idle", auto: { on: true } }), stderr: "" },
      },
      {
        match: (a) => a[0] === "docker" && a[1] === "inspect",
        result: { code: 0, stdout: `registry.local:5000/codefox/codefox-updater:${TAG}\n`, stderr: "" },
      },
    ]);
    const got = await readUpdaterFacts(runner, fennec, { UPDATER_SECRET: "s3cret" }, 1000);
    expect(got).toEqual({ journal: { state: "idle", auto: { on: true } }, imageTag: TAG });
  });

  test("a stopped updater has no tag", async () => {
    const runner = new FakeRunner([
      { match: (a) => a[1] === "exec", result: { code: 1, stdout: "", stderr: "" } },
      { match: (a) => a[1] === "inspect", result: { code: 1, stdout: "", stderr: "No such object" } },
    ]);
    expect(await readUpdaterFacts(runner, fennec, { UPDATER_SECRET: "s3cret" }, 1000)).toEqual({ journal: null, imageTag: null });
  });
});
