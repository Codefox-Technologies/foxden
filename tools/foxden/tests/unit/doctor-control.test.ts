/** Doctor's `admin-control` row: Admin's console can only change server settings while its control service
 * listens — always on wherever Admin is installed, so a service that is down is found here, not at the button. */
import { describe, expect, test } from "bun:test";
import { checkAdminControl } from "../../src/commands/doctor/checks.ts";
import { readControlFacts, type ControlFacts, type Facts } from "../../src/commands/doctor/facts.ts";
import { CONTROL_SOCKET_PATH, CONTROL_UNIT } from "../../src/control/contract.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { FakeFs, FakeRunner } from "../support/fake-runner.ts";

const admin = loadManifest("management");
const fennec = loadManifest("fennec");

function facts(control: ControlFacts | null | undefined, envValues: Record<string, string> = {}): Facts {
  return { envFileExists: true, envValues, ...(control !== undefined ? { control } : {}) } as unknown as Facts;
}
const listening = (extra: Partial<ControlFacts> = {}): ControlFacts => ({
  containerRunning: true,
  unitActive: false,
  socket: true,
  ...extra,
});

describe("admin-control", () => {
  test("no row for a product that is not Admin, a box without Admin's .env, or when nothing was gathered", () => {
    expect(checkAdminControl(facts(listening()), fennec)).toBeNull();
    expect(checkAdminControl({ envFileExists: false, envValues: {}, control: listening() } as unknown as Facts, admin)).toBeNull();
    expect(checkAdminControl(facts(undefined), admin)).toBeNull();
  });

  test("off is the operator's line and passes, named, with the way back", () => {
    const row = checkAdminControl(facts(listening(), { FOXDEN_CONTROL: "off" }), admin)!;
    expect(row).toMatchObject({ id: "admin-control", status: "pass" });
    expect(row.observed).toContain("FOXDEN_CONTROL=off");
    expect(row.fix).toContain("foxden restart --product admin");
  });

  test("listening passes, naming which of the two modes answers", () => {
    const container = checkAdminControl(facts(listening()), admin)!;
    expect(container.status).toBe("pass");
    expect(container.observed).toContain("control container");
    const unit = checkAdminControl(facts(listening({ containerRunning: false, unitActive: true })), admin)!;
    expect(unit.status).toBe("pass");
    expect(unit.observed).toContain(CONTROL_UNIT);
  });

  test("a socket nothing listens on warns: a console request would reach nothing", () => {
    const row = checkAdminControl(facts(listening({ containerRunning: false })), admin)!;
    expect(row.status).toBe("warn");
    expect(row.observed).toContain(CONTROL_SOCKET_PATH);
    expect(row.observed).toContain("neither");
    expect(row.fix).toContain("foxden console");
  });

  test("running but not listening warns, and so does nothing running at all", () => {
    const starting = checkAdminControl(facts(listening({ socket: false })), admin)!;
    expect(starting.status).toBe("warn");
    expect(starting.observed).toContain("not listening");
    const down = checkAdminControl(facts(listening({ socket: false, containerRunning: false })), admin)!;
    expect(down.status).toBe("warn");
    expect(down.observed).toContain("change none");
  });

  test("a state that could not be read warns rather than guessing", () => {
    const row = checkAdminControl(facts(null), admin)!;
    expect(row.status).toBe("warn");
    expect(row.observed).toContain("could not be read");
  });
});

describe("readControlFacts", () => {
  const ok = { code: 0, stdout: "", stderr: "" };
  const container = ["docker", "inspect", "--format", "{{.State.Running}}", "codefox-auth-control-1"];

  test("reads the container, the unit and the socket, and only those", async () => {
    const runner = new FakeRunner([
      { match: container, result: { ...ok, stdout: "true\n" } },
      { match: ["systemctl", "is-active", CONTROL_UNIT], result: { ...ok, stdout: "inactive\n", code: 3 } },
    ]);
    const fs = new FakeFs();
    fs.seed(CONTROL_SOCKET_PATH, "", 0o666);
    expect(await readControlFacts(runner, fs, admin, 1000)).toEqual({ containerRunning: true, unitActive: false, socket: true });
  });

  test("docker or systemctl refusing reads as not running, never throws", async () => {
    const runner = new FakeRunner([
      { match: container, result: { code: 1, stdout: "", stderr: "No such object" } },
      { match: ["systemctl", "is-active", CONTROL_UNIT], result: { code: 1, stdout: "", stderr: "no systemd" } },
    ]);
    expect(await readControlFacts(runner, new FakeFs(), admin, 1000)).toEqual({ containerRunning: false, unitActive: false, socket: false });
  });
});
