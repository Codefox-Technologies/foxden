/**
 * The words of the CLI: what a person types, and what Admin's control service, the deploy workflows and people's scripts
 * have always typed. The second must go on reaching the same command with the same words.
 */
import "../support/pin-home.ts";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { completeWords, main } from "../../src/main.ts";
import { COMMAND_NAMES } from "../../src/main-names.ts";
import { COMMANDS, helpText, OLD_WORDS } from "../../src/surface.ts";
import { captured } from "../support/ops-box.ts";

/** `foxden <line>` as far as the command it reaches: that command's word and the words it is handed. */
async function reaches(line: string, env: Record<string, string> = {}): Promise<string> {
  let got = "nothing";
  const load = async (name: string) => ({ run: async (args: string[]) => ((got = [name, ...args].join(" ")), 0) });
  await captured(() => main(["bun", "foxden", ...line.split(" ")], { load, env: { FOXDEN_LOCAL: "1", ...env } }));
  return got;
}

test("help is one screen, and every word, new or old, has a page of its own", async () => {
  expect(helpText("1.0.0", ["customers"]).split("\n").length).toBeLessThan(27);
  expect([...COMMAND_NAMES].sort()).toEqual([...COMMANDS.map((c) => c.word), ...Object.keys(OLD_WORDS)].sort());
  for (const word of COMMAND_NAMES) {
    const { value: code, out } = await captured(() => main(["bun", "foxden", "help", word], { env: {} }));
    expect(code, word).toBe(0);
    expect(out.length, word).toBeGreaterThan(20);
  }
});

describe("what other programs type", () => {
  test.each([
    // .github/actions/foxden-update, and the fleet's box-call
    "update --product fennec --tag 0123456789abcdef0123456789abcdef01234567 --yes --json",
    // src/control/ops.ts
    "init --products fennec,management --env-file - --non-interactive --yes --json",
    "status --product fennec --json",
    "doctor --json",
    "suite --json",
    "suite set --values-stdin --yes --json",
    "link set --only fennec,recall --json",
    "services --json",
    "config list --product fennec --json",
    "config set APP_URL --stdin --product fennec --yes --json",
    "config import - --product fennec --yes --json",
    "domain set acme.example --yes --json",
    "email set --from hello@acme.example --resend-key-stdin --yes --json",
    "email sync --json",
    "backup --schedule --product fennec --json",
    "backup --now --product fennec --json",
    "backup offsite sync --json",
    "update --all --no-self --yes --json",
    "update --all --auto on --yes --json",
    "restart --product fennec --yes --json",
    // The control service's own container, and the suite project
    "console serve",
    "suite join --product fennec --yes",
  ])("%s", async (line) => {
    expect(await reaches(line)).toBe(line);
  });
});

test("an app is a plain word, a server is --server, and each is what the commands have always read", async () => {
  expect(await reaches("logs customers worker --tail 5")).toBe("logs --product fennec worker --tail 5");
  expect(await reaches("restart Signatures")).toBe("restart --product corsac");
  expect(await reaches("status --app forms")).toBe("status --product forms");
  expect(await reaches("status --server root@203.0.113.7")).toBe("status --host root@203.0.113.7");
  const home = mkdtempSync(path.join(tmpdir(), "foxden-words-"));
  mkdirSync(path.join(home, "foxden"), { mode: 0o700 });
  const boxes = [
    { name: "office", host: "root@203.0.113.7", connectedAt: new Date().toISOString() },
    { name: "lab", host: "root@10.0.0.5", identity: "/keys/lab", jump: "ada@bastion.example.com", connectedAt: new Date().toISOString() },
  ];
  writeFileSync(path.join(home, "foxden/connection.json"), JSON.stringify({ v: 2, active: "office", boxes }), { mode: 0o600 });
  const env = { XDG_CONFIG_HOME: home };
  // The saved server, or the one named, with everything it takes to reach it.
  expect(await reaches("backup now", env)).toBe("backup --host root@203.0.113.7 now");
  expect(await reaches("logs --server lab customers", env)).toBe("logs --host root@10.0.0.5 --identity /keys/lab --jump ada@bastion.example.com --product fennec");
  // About this computer: never sent to a server.
  expect(await reaches("update foxden --check", env)).toBe("update foxden --check");
  expect(await reaches("install --list --json", env)).toBe("install --list --json");
});

test("an old word's --help is the page of what it is called now: asking for help never runs the old command", async () => {
  for (const [word, { now }] of Object.entries(OLD_WORDS)) {
    if (now === "" || now.startsWith("-")) continue;
    expect(await reaches(`${word} --help`), word).toBe(`${now} --help`);
  }
  expect(await reaches("suite join --help")).toBe("suite join --help");
  // Nor does the tab key after an old word.
  const ran: string[] = [];
  const load = async (name: string) => ({ run: async (args: string[]) => (ran.push([name, ...args].join(" ")), 0) });
  await completeWords(["doctor", "--"], {}, load);
  expect(ran).toEqual([]);
});
