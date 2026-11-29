/**
 * The box's install record (src/install-record.ts) and the three things that
 * depend on it: the locator's precedence, the manifest re-rooting that follows
 * from it, and `foxden doctor` describing the directory the install really used.
 *
 * The case is the real one: Arctic installed with
 * `foxden init --host zed-meet-aws --install-dir /opt/zed-arctic`, after which
 * every operate command wanted `--install-dir` again, and the paths printed
 * still said `/opt/recall`.
 */
import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import {
  INSTALL_RECORD_PATH,
  readInstallRecord,
  recordInstall,
} from "../../src/install-record.ts";
import {
  installedProducts,
  locateInstall,
  manifestAt,
  manifestOnBox,
  resolveProduct,
} from "../../src/commands/resolve-product.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { captureJson } from "../../src/term/json.ts";
import { run as runDoctor } from "../../src/commands/doctor.ts";
import { FakeFs, FakeRunner } from "../support/fake-runner.ts";

const ELSEWHERE = "/opt/zed-arctic";
const recall = loadManifest("recall");

/** A box with Arctic installed at `dir`, and the record `foxden init` leaves. */
function boxAt(dir: string, opts: { record?: boolean } = {}): FakeFs {
  const fs = new FakeFs();
  fs.seed(`${dir}/.env`, "TAG=latest\n", 0o600);
  if (opts.record !== false) {
    fs.seed(INSTALL_RECORD_PATH, `${JSON.stringify({ version: 1, installs: { recall: dir } }, null, 2)}\n`);
  }
  return fs;
}

describe("the install record", () => {
  test("recordInstall writes a readable row, and readInstallRecord reads it back", async () => {
    const fs = new FakeFs();
    expect(await recordInstall(fs, "recall", ELSEWHERE)).toBe(true);
    expect(await readInstallRecord(fs)).toEqual({ recall: ELSEWHERE });
    // World-readable on purpose: it carries no secret and every operator on the
    // box runs the same commands.
    expect(fs.modeOf(INSTALL_RECORD_PATH)).toBe(0o644);
  });

  test("a second product is added, not substituted", async () => {
    const fs = new FakeFs();
    await recordInstall(fs, "recall", ELSEWHERE);
    await recordInstall(fs, "fennec", "/srv/fennec");
    expect(await readInstallRecord(fs)).toEqual({ recall: ELSEWHERE, fennec: "/srv/fennec" });
  });

  test("a trailing slash is normalised away, so the dir compares equal to the manifest's spelling", async () => {
    const fs = new FakeFs();
    await recordInstall(fs, "recall", `${ELSEWHERE}/`);
    expect((await readInstallRecord(fs)).recall).toBe(ELSEWHERE);
  });

  test("absent, corrupt and relative rows all read as {} — this is on the way to every command", async () => {
    expect(await readInstallRecord(new FakeFs())).toEqual({});

    const corrupt = new FakeFs();
    corrupt.seed(INSTALL_RECORD_PATH, "{not json");
    expect(await readInstallRecord(corrupt)).toEqual({});

    const relative = new FakeFs();
    relative.seed(INSTALL_RECORD_PATH, JSON.stringify({ version: 1, installs: { recall: "opt/recall" } }));
    expect(await readInstallRecord(relative)).toEqual({});
  });
});

describe("locateInstall — precedence", () => {
  test("the recorded dir is found, where the manifest default alone would report nothing installed", async () => {
    const fs = boxAt(ELSEWHERE);
    expect(await locateInstall("recall", fs)).toBe(ELSEWHERE);
    expect(await installedProducts(fs)).toEqual(["recall"]);
  });

  test("without the record the same box reads as empty — this is the gap being closed", async () => {
    const fs = boxAt(ELSEWHERE, { record: false });
    expect(await locateInstall("recall", fs)).toBeNull();
  });

  test("a stale row whose .env is gone falls through to the manifest default, never a phantom", async () => {
    const fs = new FakeFs();
    fs.seed(`${recall.installDir}/.env`, "TAG=latest\n", 0o600);
    fs.seed(INSTALL_RECORD_PATH, JSON.stringify({ version: 1, installs: { recall: "/opt/gone" } }));
    expect(await locateInstall("recall", fs)).toBe(recall.installDir);
  });

  test("legacy dirs still work when nothing is recorded", async () => {
    const legacy = recall.legacyInstallDirs[0]!;
    const fs = new FakeFs();
    fs.seed(`${legacy}/.env`, "TAG=latest\n", 0o600);
    expect(await locateInstall("recall", fs)).toBe(legacy);
  });
});

describe("manifestAt — what moves with the install dir and what does not", () => {
  test("installDir and the bot's last-auth marker move; the compose project name does not", () => {
    const at = manifestAt(recall, ELSEWHERE);
    expect(at.installDir).toBe(ELSEWHERE);
    // `./data/bot-service` is a RELATIVE bind mount in docker-compose.yml, so it
    // follows the project directory.
    expect(at.botIdentity?.sessionAgeCheckPath).toBe(`${ELSEWHERE}/data/bot-service/last-auth`);
    // manifests/recall.yaml pins this CONSTANT: the named volume is keyed by it,
    // not by where the stack was staged.
    expect(at.stack.name).toBe(recall.stack.name);
  });

  test("the compiled manifest is untouched, and re-rooting to its own dir is identity", () => {
    manifestAt(recall, ELSEWHERE);
    expect(recall.installDir).toBe("/opt/recall");
    expect(recall.botIdentity?.sessionAgeCheckPath).toBe("/opt/recall/data/bot-service/last-auth");
    expect(manifestAt(recall, recall.installDir)).toBe(recall);
  });

  test("manifestOnBox re-roots from the record, so a bare command needs no --install-dir", async () => {
    const m = await manifestOnBox("recall", boxAt(ELSEWHERE));
    expect(m.installDir).toBe(ELSEWHERE);
    expect(m.botIdentity?.sessionAgeCheckPath).toBe(`${ELSEWHERE}/data/bot-service/last-auth`);
  });

  test("resolveProduct auto-detects the product at the recorded dir", async () => {
    const r = await resolveProduct([], boxAt(ELSEWHERE), {});
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.manifest.id).toBe("recall");
      expect(r.manifest.installDir).toBe(ELSEWHERE);
      expect(r.defaulted).toBe(false);
    }
  });
});

describe("what the operator is told after an install elsewhere", () => {
  /** doctor over the recorded box; only the rows that render a path matter here. */
  async function doctorRows(fs: FakeFs, args: string[] = []): Promise<{ id: string; observed: string }[]> {
    const [, docs] = await captureJson(() =>
      runDoctor(["--json", ...args], { env: {}, runner: new FakeRunner([]), fs }),
    );
    return (docs[0] as { checks?: { id: string; observed: string }[] }).checks ?? [];
  }

  test("doctor names the recorded dir, not /opt/recall, for the bot marker and the backups", async () => {
    const rows = await doctorRows(boxAt(ELSEWHERE));
    const said = rows.map((r) => r.observed).join("\n");
    expect(said).toContain(`${ELSEWHERE}/data/bot-service/last-auth`);
    expect(said).not.toContain("/opt/recall/data/bot-service/last-auth");
    expect(said).toContain(`${ELSEWHERE}/backups`);
  });

  test("an explicit --install-dir still wins over the record", async () => {
    const fs = boxAt(ELSEWHERE);
    fs.seed("/srv/arctic/.env", "TAG=latest\n", 0o600);
    const said = (await doctorRows(fs, ["--install-dir", "/srv/arctic"])).map((r) => r.observed).join("\n");
    expect(said).toContain("/srv/arctic/data/bot-service/last-auth");
    expect(said).not.toContain(`${ELSEWHERE}/data/bot-service/last-auth`);
  });
});
