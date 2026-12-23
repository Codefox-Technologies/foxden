/**
 * What foxden says about a server it has just installed, to the person who installed it: usually somebody who is not
 * root, with no mail set up and nothing wrong. Each of these was reported as a problem on a healthy new server.
 */
import "../support/pin-terminal.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { run as consoleCommand, type ConsoleDeps } from "../../src/commands/console.ts";
import { requiredEnvKeys } from "../../src/commands/doctor/checks.ts";
import { emailInScope } from "../../src/commands/doctor/facts.ts";
import { CONTROL_SOCKET_PATH } from "../../src/control/contract.ts";
import { Elevation, ElevatingRunner } from "../../src/elevate.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { isMissingExecutable } from "../../src/ports/runner.ts";
import { planAdopt, planSuite, type SuiteProduct } from "../../src/suite-record.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { FakeFs, FakeRunner } from "../support/fake-runner.ts";
import { captured, ok } from "../support/ops-box.ts";

const product = (id: "corsac" | "fennec", env: Record<string, string>): SuiteProduct => {
  const manifest = loadManifest(id);
  return { id, name: manifest.name, env, contract: new Set([...manifest.env.map((r) => r.key), ...manifest.unmanaged]) } as SuiteProduct;
};

test("a command that works on the box reads as root from its first step, and a missing program is still a missing program", async () => {
  const base = new FakeRunner([
    { match: ["sudo", "-n", "true"], result: ok() },
    { match: ["sudo", "-n", "--", "crontab", "-l"], result: ok("15 1 * * * /opt/codefox-crm/backup.sh\n") },
    { match: ["sudo", "-n", "--", "claude", "mcp", "list"], result: { code: 1, stdout: "", stderr: "sudo: claude: command not found\n" } },
  ]);
  const elevation = new Elevation(base, { user: "ada", canAsk: false, say: () => undefined, askPassword: async () => Symbol("cancel") });
  elevation.throughout();
  const runner = new ElevatingRunner(base, elevation);
  // `crontab -l` as ada answers with ada's own (empty) table: "no backup cron" on a server whose backups run.
  expect((await runner.run(["crontab", "-l"])).stdout).toContain("backup.sh");
  expect(isMissingExecutable(await runner.run(["claude", "mcp", "list"]).catch((err) => err))).toBe(true);
});

test("somebody sudo does not serve still reads a server that is theirs, and cannot start to change one that is not", async () => {
  const box = () => new FakeRunner([{ match: ["sudo", "-n", "true"], result: { code: 1, stdout: "", stderr: "sudo: a password is required" } }, { match: ["docker", "ps"], result: ok("app\n") }]);
  const over = (base: FakeRunner, must: boolean) => {
    const elevation = new Elevation(base, { user: "ada", canAsk: false, say: () => undefined, askPassword: async () => Symbol("cancel") });
    elevation.throughout(must);
    return new ElevatingRunner(base, elevation).run(["docker", "ps"]);
  };
  expect((await over(box(), false)).stdout).toBe("app\n");
  await expect(over(box(), true)).rejects.toThrow("cannot ask for a sudo password");
});

test("mail nobody set up is not a mail problem", () => {
  for (const id of ["fennec", "corsac", "library", "pampas", "communications"] as const) {
    const manifest = loadManifest(id);
    expect(emailInScope(manifest, { EMAIL_FROM: "ada@example.com" }), id).toBe(false);
    expect(emailInScope(manifest, { [manifest.email!.resendApiKeyEnv!]: "re_0123456789abcdef" }), id).toBe(true);
    expect(emailInScope(manifest, { SMTP_URL: "smtp://mail.example.com" }), id).toBe(true);
  }
  // Corsac is given the Owner's address as its sender; the other apps wait for a key before they are given it too.
  const apps = [product("corsac", { EMAIL_FROM: "ada@example.com" }), product("fennec", {})];
  expect(planAdopt({}, apps).take.map((t) => t.key)).not.toContain("EMAIL_FROM");
  expect(planSuite({ EMAIL_FROM: "ada@example.com" }, apps).ops.size).toBe(0);
  const both = planSuite({ EMAIL_FROM: "ada@example.com", RESEND_API_KEY: "re_0123456789abcdef" }, apps);
  expect(both.ops.get("fennec")?.map((o) => o.key).sort()).toEqual(["EMAIL_FROM", "RESEND_API_KEY"]);
});

test("a setting pinned to blank is met by a file that does not carry it", () => {
  const library = loadManifest("library");
  expect(library.env.find((r) => r.key === "COMPOSE_PROFILES")).toMatchObject({ kind: "fixed", value: "" });
  expect(requiredEnvKeys(library).soft).not.toContain("COMPOSE_PROFILES");
});

test("the control service that comes with Admin is on, and off is one line in Admin's .env", async () => {
  const dir = "/opt/codefox-auth";
  const fs = new FakeFs();
  fs.seed(`${dir}/.env`, "APP_ORIGIN=https://admin.example.com\n", 0o600);
  fs.seed(`${dir}/docker-compose.deploy.yml`, readFileSync(path.join(import.meta.dir, "../../../../products/admin/apps/auth/docker-compose.deploy.yml"), "utf8"));
  fs.seed(CONTROL_SOCKET_PATH, "");
  const calls: string[][] = [];
  const runner = { run: async (argv: string[]) => (calls.push(argv), ok(argv.includes("inspect") ? "true\n" : "")) };
  const caps = resolveCapabilities({ argv: ["--json", "--yes"], env: {}, isTTY: false });
  const say = async (...args: string[]) => JSON.parse((await captured(() => consoleCommand([...args, "--json", "--yes"], { fs, runner, caps, env: {} } as ConsoleDeps))).out);

  expect(await say()).toMatchObject({ ok: true, state: "on" });
  expect(await say("off")).toMatchObject({ ok: true, changed: true, state: "off" });
  expect(await fs.readFile(`${dir}/.env`)).toContain("FOXDEN_CONTROL=off");
  // Admin is recreated so its container reads the line; no second service is installed beside it.
  expect(calls.some((argv) => argv.includes("up"))).toBe(true);
  expect(calls.some((argv) => argv[0] === "systemctl")).toBe(false);
  expect(await say("on")).toMatchObject({ ok: true, changed: true, state: "on" });
  expect(await fs.readFile(`${dir}/.env`)).not.toContain("FOXDEN_CONTROL=off");
});
