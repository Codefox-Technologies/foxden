import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { anyGap, declaresAutoImage, describeGaps, profileList, seedOpsFor, sidecarOnOtherBuild, upArgv, type UpdaterGaps } from "../../src/updater/enable.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { FakeFs } from "../support/fake-runner.ts";

const NONE: UpdaterGaps = { profile: false, secret: false, container: false };

describe("a sidecar running another build", () => {
  const SHA = "a".repeat(40);
  const C = "corsac-updater-1";

  test("is seen from docker ps's image column, and only for this container", () => {
    expect(sidecarOnOtherBuild(`${C} ghcr.io/codefox-technologies/foxden-suite/codefox-updater:${"b".repeat(40)}\n`, C, SHA)).toBe(true);
    expect(sidecarOnOtherBuild(`${C} ghcr.io/codefox-technologies/foxden-suite/codefox-updater:latest\n`, C, SHA)).toBe(true);
    expect(sidecarOnOtherBuild(`${C} ghcr.io/codefox-technologies/foxden-suite/codefox-updater:${SHA}\n`, C, SHA)).toBe(false);
    expect(sidecarOnOtherBuild(`pampas-updater-1 ghcr.io/x/codefox-updater:latest\n`, C, SHA)).toBe(false);
  });

  test("unknown is not stale: no image column, or not running, moves nothing", () => {
    expect(sidecarOnOtherBuild(`${C}\n`, C, SHA)).toBe(false);
    expect(sidecarOnOtherBuild("", C, SHA)).toBe(false);
  });

  test("is one enable step, worded as a move, and needs no new secret", () => {
    const gaps: UpdaterGaps = { ...NONE, image: true };
    expect(anyGap(gaps)).toBe(true);
    expect(describeGaps(gaps, "S")).toEqual(["move the updater container to this build"]);
    expect(seedOpsFor(gaps, { profilesRaw: "updater", secretEnv: "S", secret: "x" })).toEqual([]);
    expect(upArgv(["docker", "compose"], "updater", gaps)).toEqual(["docker", "compose", "up", "-d", "updater"]);
  });
});

describe("updater gaps", () => {
  test("no gap is no work", () => {
    expect(anyGap(NONE)).toBe(false);
    expect(describeGaps(NONE, "ARCTIC_UPDATER_SECRET")).toEqual([]);
    expect(seedOpsFor(NONE, { profilesRaw: "tls", secretEnv: "S", secret: "x" })).toEqual([]);
  });

  test("blanks and spacing in COMPOSE_PROFILES survive the round trip", () => {
    expect(profileList(" tls , , updater ")).toEqual(["tls", "updater"]);
    const ops = seedOpsFor({ ...NONE, profile: true }, { profilesRaw: " tls , ", secretEnv: "S", secret: "x" });
    expect(ops).toEqual([{ key: "COMPOSE_PROFILES", value: "tls,updater" }]);
  });

  test("an empty COMPOSE_PROFILES becomes the profile alone, not a leading comma", () => {
    const ops = seedOpsFor({ ...NONE, profile: true }, { profilesRaw: "", secretEnv: "S", secret: "x" });
    expect(ops[0]!.value).toBe("updater");
  });

  // The guard init's re-run backfill uses: a secret an earlier install generated
  // is never clobbered by a container that is merely stopped.
  test("the secret op is ifBlank", () => {
    const ops = seedOpsFor({ ...NONE, secret: true }, { profilesRaw: "", secretEnv: "S", secret: "deadbeef" });
    expect(ops).toEqual([{ key: "S", value: "deadbeef", ifBlank: true }]);
  });

  test("the steps read in the order the apply performs them", () => {
    expect(describeGaps({ profile: true, secret: true, container: true }, "S")).toEqual([
      'add "updater" to COMPOSE_PROFILES in .env',
      "generate S (32 random bytes) in .env",
      "start the updater container",
    ]);
  });

  // A running container on a new secret is the case that looks like the sidecar
  // simply refusing every request, so it gets its own sentence and its own flag.
  test("a new secret on a running container says recreate, and passes --force-recreate", () => {
    const gaps: UpdaterGaps = { profile: false, secret: true, container: false };
    expect(describeGaps(gaps, "S")).toEqual([
      "generate S (32 random bytes) in .env",
      "recreate the updater container so it reads the new secret",
    ]);
    expect(upArgv(["docker", "compose"], "updater", gaps)).toEqual([
      "docker", "compose", "up", "-d", "--force-recreate", "updater",
    ]);
  });

  test("a stopped container with its secret intact is started in place", () => {
    expect(upArgv(["docker", "compose"], "updater", { ...NONE, container: true })).toEqual([
      "docker", "compose", "up", "-d", "updater",
    ]);
  });

  test("another key the sidecar reads changed: forced, since compose does not hash env_file", () => {
    expect(upArgv(["docker", "compose"], "updater", { ...NONE, profile: true }, true)).toEqual([
      "docker", "compose", "up", "-d", "--force-recreate", "updater",
    ]);
  });
});

describe("the image automatic updates follow, as staged on the box", () => {
  const manifest = loadManifest("pampas");
  const at = (compose: string) => {
    const fs = new FakeFs();
    fs.seed("/opt/pampas/docker-compose.deploy.yml", compose);
    return declaresAutoImage(fs, "/opt/pampas", manifest);
  };

  test("found in either of compose's environment spellings", async () => {
    expect(await at("services:\n  updater:\n    environment:\n      UPDATER_IMAGE: codefox-pampas\n")).toBe(true);
    expect(await at("services:\n  updater:\n    environment:\n      - UPDATER_IMAGE=codefox-pampas\n")).toBe(true);
  });

  test("absent, blank, on another service, or no file at all: not declared", async () => {
    expect(await at("services:\n  updater:\n    environment:\n      UPDATER_APP_ID: x\n")).toBe(false);
    expect(await at("services:\n  updater:\n    environment:\n      UPDATER_IMAGE: \"\"\n")).toBe(false);
    expect(await at("services:\n  app:\n    environment:\n      UPDATER_IMAGE: codefox-pampas\n")).toBe(false);
    expect(await declaresAutoImage(new FakeFs(), "/opt/pampas", manifest)).toBe(false);
  });
});
