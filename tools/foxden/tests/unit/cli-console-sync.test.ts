// The CLI says what the console says about updates and setup: one short SHA, one word list for the updater's states,
// advisory warnings kept apart from things to fix, the same grouping of what is left to set up.
import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homeLine, type MenuState } from "../../src/commands/nav.ts";
import { countOutcomes } from "../../src/commands/update-all.ts";
import { checkEscrowWarning } from "../../src/commands/doctor/checks.ts";
import { journalWords, shortTag } from "../../src/updater/client.ts";
import { capabilitiesOf, capabilityLines } from "../../src/capability-view.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { JOURNAL_WORDS } from "@codefox/shared/updates/words.ts";
import { shortSha } from "@codefox/shared/updates/build-stamp.ts";
import { OPTIONAL_STATE, groupConfigState, isOptionalItem } from "@codefox/shared/contracts/config-state.ts";

const SRC = join(import.meta.dir, "../../src");

describe("one short SHA", () => {
  test("shortTag is the console's shortSha, and no command slices a tag by hand", () => {
    const sha = "ABCDEF0123456789abcdef0123456789abcdef01";
    expect(shortTag(sha)).toBe(shortSha(sha));
    expect(shortTag(sha)).toHaveLength(10);
    const offenders = readdirSync(SRC, { recursive: true })
      .map(String)
      .filter((f) => f.endsWith(".ts") && f !== "adapters/ssh-runner.ts")
      .filter((f) => /\.slice\(0, 12\)/.test(readFileSync(join(SRC, f), "utf8")));
    expect(offenders).toEqual([]);
  });
});

describe("the updater's states in words", () => {
  test("a person reads the label, never the token", () => {
    expect(journalWords("rolled-back")).toBe("rolled back");
    expect(journalWords("rollback-failed")).toBe("rollback failed");
    expect(JOURNAL_WORDS["rollback-failed"].chip).toBe("Needs an operator");
    expect(journalWords("some-future-state")).toBe("some-future-state");
    expect(journalWords(undefined)).toBe("unknown");
    for (const state of Object.keys(JOURNAL_WORDS)) expect(journalWords(state as never)).not.toMatch(/^[a-z]+-[a-z]+$/);
    expect(journalWords("restoring-db")).toBe("putting the pre-update database back");
  });
});

describe("update --all counts", () => {
  test("updated, already current and skipped are three numbers", () => {
    expect(countOutcomes([{ status: "updated" }, { status: "updated" }, { status: "unchanged" }, { status: "skipped" }, { status: "declined" }])).toEqual({
      updated: 2,
      current: 1,
      skipped: 2,
    });
  });
});

describe("doctor: advisory warnings", () => {
  test("a reminder nothing is wrong without is flagged advisory, in the JSON row too", () => {
    const manifest = loadManifest("recall");
    const row = checkEscrowWarning({ envFileExists: true } as never, manifest);
    expect(row.status).toBe("warn");
    expect(row.advisory).toBe(true);
    expect(JSON.parse(JSON.stringify(row)).advisory).toBe(true);
  });
});

describe("setup: one grouping, one optional set", () => {
  test("the same missing capability in two products is one task naming both; google is optional, ai is not", () => {
    expect(isOptionalItem({ id: "google", status: "missing" })).toBe(true);
    expect(isOptionalItem({ id: "google", status: "ready" })).toBe(false);
    expect(isOptionalItem({ id: "ai", status: "missing" })).toBe(false);
    const line = { label: "Email", state: "Not set up", turnsOff: "mail is off", fix: "set it up", tone: "attention" as const };
    const groups = groupConfigState([
      { app: "fennec", name: "Fennec", lines: [line] },
      { app: "corsac", name: "Corsac", lines: [line, { ...line, label: "Google", state: OPTIONAL_STATE, tone: "optional" }] },
    ]);
    expect(groups.todo).toHaveLength(1);
    expect(groups.todo[0]!.products).toEqual(["Fennec", "Corsac"]);
    expect(groups.optional).toHaveLength(1);
  });

  test("people not handed over in two products is two tasks, each with its own id in the fix", () => {
    const people = (id: string, name: string) => {
      const view = capabilitiesOf({ id, name }, new Map([["CODEFOX_AUTH_ORIGIN", "https://admin.example.com"], ["CODEFOX_AUTH_FEED_SECRET", "x"], ["CODEFOX_AUTH_ISSUER", "https://admin.example.com"]]))!;
      return { ...view, items: view.items.filter((i) => i.id === "people") };
    };
    const views = [people("fennec", "Fennec"), people("corsac", "Corsac")];
    expect(views.every((v) => v.items.length === 1)).toBe(true);
    const caps = { columns: 100, unicode: true, color: "none" } as never;
    const text = capabilityLines(views, caps).join("\n");
    expect(text).toMatch(/2 to finish/);
    expect(text).not.toContain("<id>");
    expect(text).toContain("--product fennec");
    expect(text).toContain("--product corsac");
  });

  test("foxden services leads with N to finish and keeps the full grid behind --all", () => {
    const view = capabilitiesOf({ id: "fennec", name: "Fennec" }, new Map())!;
    const caps = { columns: 100, unicode: true, color: "none" } as never;
    const short = capabilityLines([view], caps).join("\n");
    expect(short).toMatch(/\d+ to finish/);
    expect(short).toMatch(/\d+ of \d+ settings are set up/);
    expect(capabilityLines([view], caps, true).length).toBeGreaterThan(capabilityLines([view], caps).length);
  });
});

describe("the launcher's home line leads with what is wrong", () => {
  const base: MenuState = { installed: true, signedIn: null, host: null, localIsServer: true };
  const doctor = (warn: number, fail: number) => ({
    summary: { pass: 10, warn, fail, failing: [], warning: [], verdictWord: "" },
    ageMs: 120_000,
  });
  const status = (unhealthy: number, backupAgeH: number | null) => ({
    summary: { product: "arctic", version: "0.2.0", services: 6, healthy: 6 - unhealthy, unhealthy, diskFraction: 0.3, backupAgeH },
    ageMs: 60_000,
  });

  test("a clean box says all well and when it was checked, with no service count or version", () => {
    const line = homeLine({ ...base, verdicts: { doctor: doctor(0, 0), status: status(0, 3) } })!;
    expect(line).toStartWith("all well, checked");
    expect(line).not.toContain("service");
    expect(line).not.toContain("0.2.0");
  });

  test("a failure, an unhealthy service and a stale backup come first", () => {
    const line = homeLine({ ...base, verdicts: { doctor: doctor(0, 1), status: status(1, 100) } })!;
    expect(line.startsWith("1 failure")).toBe(true);
    expect(line).toContain("1 service unhealthy");
    expect(line).toContain("backup");
  });
});
