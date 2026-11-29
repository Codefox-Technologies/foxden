/**
 * `foxden suite`: the shared facts in /etc/foxden/suite.env, projected into each product's `.env`. A value a product
 * already holds is kept (existing boxes boot unchanged), a blank is filled under the product's own spelling, a
 * difference is a conflict in plain words, and no value ever reaches output or argv.
 */
import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { run } from "../../src/commands/suite.ts";
import { readEnvValues } from "../../src/env/parse.ts";
import { SUITE_ENV_PATH, canonicalFact, disagreeingFacts, planSuite } from "../../src/suite-record.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { contractKeys } from "../../src/suite-record.ts";
import { boxRun, machine } from "../support/surface-box.ts";
import { FakeFs } from "../support/fake-runner.ts";

const suite = (args: string[], deps: Parameters<typeof run>[1]) => boxRun(run, args, deps, { tty: false, columns: 100 });

const GOOGLE = "google-client-id-from-the-suite-record";
const OTHER = "a-different-client-id-set-by-hand";
const SECRET = "google-secret-must-never-be-printed";

/** Fennec, Corsac and Arctic as `init` leaves them, plus the record. */
function box(record: string, fennec = "", corsac = "", arctic = ""): FakeFs {
  const fs = new FakeFs();
  fs.seed(SUITE_ENV_PATH, record, 0o600);
  fs.seed("/opt/codefox-crm/.env", `APP_ORIGIN=https://crm.example.com\n${fennec}`, 0o600);
  fs.seed("/opt/corsac/.env", `BASE_URL=https://sign.example.com\n${corsac}`, 0o600);
  if (arctic) fs.seed("/opt/recall/.env", arctic, 0o600);
  return fs;
}

describe("planSuite", () => {
  const fennec = loadManifest("fennec");
  const product = (env: Record<string, string>) => ({ id: "fennec", name: "Fennec", contract: contractKeys(fennec), env });

  test("fills a blank, agrees with an equal value, and reports a different one without touching it", () => {
    const record = { GOOGLE_CLIENT_ID: GOOGLE, GOOGLE_CLIENT_SECRET: SECRET };
    const plan = planSuite(record, [product({ GOOGLE_CLIENT_ID: OTHER })]);
    expect(plan.conflicts.map((c) => c.key)).toEqual(["GOOGLE_CLIENT_ID"]);
    expect(plan.ops.get("fennec")).toEqual([{ key: "GOOGLE_CLIENT_SECRET", value: SECRET }]);
    expect(planSuite(record, [product({ GOOGLE_CLIENT_ID: GOOGLE, GOOGLE_CLIENT_SECRET: SECRET })]).ops.size).toBe(0);
    expect(planSuite(record, [product({ GOOGLE_CLIENT_ID: OTHER })], { force: true }).ops.get("fennec")).toContainEqual({ key: "GOOGLE_CLIENT_ID", value: GOOGLE });
  });

  test("a fact the product's contract does not name is not written there", () => {
    const plan = planSuite({ ANTHROPIC_API_KEY: "sk-ant-suite" }, [product({})]);
    expect(plan.rows).toEqual([{ fact: "ANTHROPIC_API_KEY", product: "fennec", key: "ANTHROPIC_API_KEY", state: "not-used" }]);
    expect(plan.ops.size).toBe(0);
  });

  test("Library gets the Resend key and its sender together or neither: half a pair does not boot (FL-25)", () => {
    const library = loadManifest("library");
    const lib = (env: Record<string, string>) => ({ id: "library", name: "Library", contract: contractKeys(library), env, mailPaired: library.email?.paired === true });
    const both = planSuite({ RESEND_API_KEY: "re_suite", EMAIL_FROM: "Acme <hi@example.com>" }, [lib({})]);
    expect(both.ops.get("library")).toEqual([
      { key: "RESEND_API_KEY", value: "re_suite" },
      { key: "LIBRARY_EMAIL_FROM", value: "Acme <hi@example.com>" },
    ]);
    const keyOnly = planSuite({ RESEND_API_KEY: "re_suite", GOOGLE_CLIENT_ID: GOOGLE }, [lib({})]);
    expect(keyOnly.ops.get("library")).toEqual([{ key: "GOOGLE_CLIENT_ID", value: GOOGLE }]);
    expect(keyOnly.rows.find((r) => r.key === "RESEND_API_KEY")?.state).toBe("waits");
    expect(planSuite({ EMAIL_FROM: "hi@example.com" }, [lib({})]).ops.size).toBe(0);
    // The other half already there: the missing one is filled.
    expect(planSuite({ EMAIL_FROM: "hi@example.com" }, [lib({ RESEND_API_KEY: "re_own" })]).ops.get("library")).toEqual([{ key: "LIBRARY_EMAIL_FROM", value: "hi@example.com" }]);
  });

  test("Admin's allowed Entra tenants reach Arctic: one id there pins the authority a single-tenant app needs (FL-25)", () => {
    const arctic = { id: "recall", name: "Arctic", contract: contractKeys(loadManifest("recall")), env: {} };
    expect(planSuite({ ENTRA_ALLOWED_TENANTS: "contoso-tenant-id" }, [arctic]).ops.get("recall")).toEqual([
      { key: "ENTRA_ALLOWED_TENANTS", value: "contoso-tenant-id" },
    ]);
  });

  test("lists compare as sets: order, case and spacing do not make a conflict", () => {
    expect(canonicalFact("ALLOWED_EMAIL_DOMAINS", "B.com, a.com")).toBe(canonicalFact("ALLOWED_EMAIL_DOMAINS", "a.com,b.com"));
    expect(canonicalFact("GOOGLE_CLIENT_ID", " x ")).toBe("x");
  });

  test("disagreeingFacts finds the same fact typed differently in two products, and only that", () => {
    const corsac = { id: "corsac", name: "Corsac", contract: contractKeys(loadManifest("corsac")), env: { ALLOWED_EMAIL_DOMAINS: "a.com" } };
    const same = { ...product({ ALLOWED_EMAIL_DOMAINS: "A.com" }) };
    expect(disagreeingFacts([corsac, same])).toEqual([]);
    const apart = disagreeingFacts([corsac, product({ ALLOWED_EMAIL_DOMAINS: "b.com" })]);
    expect(apart).toEqual([{ fact: "ALLOWED_EMAIL_DOMAINS", groups: [["corsac"], ["fennec"]] }]);
  });
});

describe("foxden suite", () => {
  test("bare: who holds each fact; sync is the next step", async () => {
    const got = await suite(["--json"], { fs: box(`GOOGLE_CLIENT_ID=${GOOGLE}\n`), runner: machine().runner });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ present: true, facts: ["GOOGLE_CLIENT_ID"] });
    const prose = await suite([], { fs: box(`GOOGLE_CLIENT_ID=${GOOGLE}\n`), runner: machine().runner });
    expect(prose.out).toContain("foxden suite sync");
    expect(prose.out).not.toContain(GOOGLE);
  });

  test("sync: fills Fennec under its name, Arctic under its own spelling, recreates, and shows no value", async () => {
    const fs = box(`GOOGLE_CLIENT_ID=${GOOGLE}\nGOOGLE_CLIENT_SECRET=${SECRET}\n`, "", "", "APP_URL=https://meet.example.com\n");
    const m = machine();
    const got = await suite(["sync", "--yes", "--json"], { fs, runner: m.runner });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ changed: true });
    const fennec = readEnvValues(await fs.readFile("/opt/codefox-crm/.env"));
    expect(fennec.get("GOOGLE_CLIENT_ID")).toBe(GOOGLE);
    expect(fennec.get("GOOGLE_CLIENT_SECRET")).toBe(SECRET);
    const arctic = readEnvValues(await fs.readFile("/opt/recall/.env"));
    expect(arctic.get("AUTH_GOOGLE_ID")).toBe(GOOGLE);
    expect(fs.modeOf("/opt/codefox-crm/.env")).toBe(0o600);
    const everything = `${got.out}${got.err}${m.calls.flat().join(" ")}`;
    expect(everything).not.toContain(GOOGLE);
    expect(everything).not.toContain(SECRET);
    expect(m.calls.filter((c) => c.at(-2) === "up" && c.at(-1) === "-d").length).toBeGreaterThanOrEqual(2);
    const again = await suite(["sync", "--yes", "--json"], { fs, runner: machine().runner });
    expect(again.doc).toMatchObject({ changed: false });
  });

  test("a value a product already holds is kept, said in plain words, and replaced only by --force", async () => {
    const fs = box(`GOOGLE_CLIENT_ID=${GOOGLE}\n`, `GOOGLE_CLIENT_ID=${OTHER}\n`);
    const kept = await suite(["sync", "--yes"], { fs, runner: machine().runner });
    expect(kept.code).toBe(0);
    expect(`${kept.out}${kept.err}`).toContain("Fennec keeps its own");
    expect(`${kept.out}${kept.err}`).toContain("foxden suite sync --force");
    expect(`${kept.out}${kept.err}`).not.toContain(OTHER);
    expect(readEnvValues(await fs.readFile("/opt/codefox-crm/.env")).get("GOOGLE_CLIENT_ID")).toBe(OTHER);
    const forced = await suite(["sync", "--force", "--yes", "--json"], { fs, runner: machine().runner });
    expect(forced.doc).toMatchObject({ changed: true });
    expect(readEnvValues(await fs.readFile("/opt/codefox-crm/.env")).get("GOOGLE_CLIENT_ID")).toBe(GOOGLE);
  });

  test("--dry-run changes nothing; with no record there is nothing to write", async () => {
    const fs = box(`GOOGLE_CLIENT_ID=${GOOGLE}\n`);
    const m = machine();
    const dry = await suite(["sync", "--dry-run", "--json"], { fs, runner: m.runner });
    expect(dry.doc).toMatchObject({ dryRun: true });
    expect(readEnvValues(await fs.readFile("/opt/codefox-crm/.env")).get("GOOGLE_CLIENT_ID")).toBeUndefined();
    expect(m.calls).toHaveLength(0);
    const none = new FakeFs();
    none.seed("/opt/corsac/.env", "BASE_URL=https://sign.example.com\n", 0o600);
    expect((await suite(["sync", "--yes", "--json"], { fs: none, runner: machine().runner })).code).toBe(3);
  });
});

describe("foxden suite adopt", () => {
  const both = (record = "") => box(record, `GOOGLE_CLIENT_ID=${GOOGLE}\nALLOWED_EMAIL_DOMAINS=a.com\n`, "ALLOWED_EMAIL_DOMAINS=b.com\n", `AUTH_GOOGLE_ID=${GOOGLE}\n`);

  test("records what products agree on (under the suite's name), leaves disagreements and every product's .env alone", async () => {
    const fs = both();
    const m = machine();
    const got = await suite(["adopt", "--yes", "--json"], { fs, runner: m.runner });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ changed: true, adopted: ["GOOGLE_CLIENT_ID"] });
    expect((got.doc as { disagreements: Array<{ fact: string }> }).disagreements.map((d) => d.fact)).toEqual(["ALLOWED_EMAIL_DOMAINS"]);
    expect(readEnvValues(await fs.readFile(SUITE_ENV_PATH)).get("GOOGLE_CLIENT_ID")).toBe(GOOGLE);
    expect(fs.modeOf(SUITE_ENV_PATH)).toBe(0o600);
    expect(readEnvValues(await fs.readFile("/opt/corsac/.env")).get("ALLOWED_EMAIL_DOMAINS")).toBe("b.com");
    expect(m.calls).toHaveLength(0);
    expect(`${got.out}${got.err}`).not.toContain(GOOGLE);
  });

  test("keeps the record as it was beside the new one, and never overrides an entry in it", async () => {
    const fs = both(`# mine\nGOOGLE_CLIENT_ID=${OTHER}\n`);
    const got = await suite(["adopt", "--yes", "--json"], { fs, runner: machine().runner });
    expect(got.doc).toMatchObject({ adopted: [] });
    expect(readEnvValues(await fs.readFile(SUITE_ENV_PATH)).get("GOOGLE_CLIENT_ID")).toBe(OTHER);
  });

  test("a record that exists is backed up before adopt writes to it", async () => {
    const fs = both("EMAIL_FROM=hi@example.com\n");
    await suite(["adopt", "--yes", "--json"], { fs, runner: machine().runner });
    expect(await fs.readFile(`${SUITE_ENV_PATH}.before-adopt`)).toBe("EMAIL_FROM=hi@example.com\n");
  });

  test("--dry-run writes nothing", async () => {
    const fs = both();
    const got = await suite(["adopt", "--dry-run", "--json"], { fs, runner: machine().runner });
    expect(got.doc).toMatchObject({ dryRun: true });
    expect(readEnvValues(await fs.readFile(SUITE_ENV_PATH)).get("GOOGLE_CLIENT_ID")).toBeUndefined();
  });
});

describe("foxden suite set", () => {
  test("records a plain fact, then syncs it into the products that use it", async () => {
    const fs = box("", "", "", "");
    const m = machine();
    const got = await suite(["set", "ALLOWED_EMAIL_DOMAINS", "example.com", "--yes", "--json"], { fs, runner: m.runner });
    expect(got.code).toBe(0);
    expect(readEnvValues(await fs.readFile(SUITE_ENV_PATH)).get("ALLOWED_EMAIL_DOMAINS")).toBe("example.com");
    expect(readEnvValues(await fs.readFile("/opt/corsac/.env")).get("ALLOWED_EMAIL_DOMAINS")).toBe("example.com");
    expect(m.calls.some((c) => c.at(-2) === "up")).toBe(true);
  });

  test("a secret never rides on argv, and a name that is not a shared fact is refused", async () => {
    const fs = box("");
    const secretOnArgv = await suite(["set", "RESEND_API_KEY", "re_abc123", "--yes"], { fs, runner: machine().runner });
    expect(secretOnArgv.code).toBe(2);
    expect(`${secretOnArgv.out}${secretOnArgv.err}`).toContain("--stdin");
    expect(`${secretOnArgv.out}${secretOnArgv.err}`).not.toContain("re_abc123");
    expect((await suite(["set", "APP_SECRET", "x", "--yes"], { fs, runner: machine().runner })).code).toBe(2);
    expect((await fs.readFile(SUITE_ENV_PATH)).includes("re_abc123")).toBe(false);
  });

  test("--stdin reads one value; --values-stdin sets several facts together and syncs once, so a pair is never half set", async () => {
    const fs = box("");
    const one = await suite(["set", "GOOGLE_CLIENT_SECRET", "--stdin", "--yes", "--json"], { fs, runner: machine().runner, readStdin: async () => `${SECRET}\n` });
    expect(one.code).toBe(0);
    expect(readEnvValues(await fs.readFile(SUITE_ENV_PATH)).get("GOOGLE_CLIENT_SECRET")).toBe(SECRET);

    const pair = box("");
    const m = machine();
    const got = await suite(["set", "--values-stdin", "--yes", "--json"], {
      fs: pair,
      runner: m.runner,
      readStdin: async () => JSON.stringify({ GOOGLE_CLIENT_ID: GOOGLE, GOOGLE_CLIENT_SECRET: SECRET }),
    });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ changed: true });
    const record = readEnvValues(await pair.readFile(SUITE_ENV_PATH));
    expect([record.get("GOOGLE_CLIENT_ID"), record.get("GOOGLE_CLIENT_SECRET")]).toEqual([GOOGLE, SECRET]);
    for (const env of ["/opt/codefox-crm/.env", "/opt/corsac/.env"]) {
      const held = readEnvValues(await pair.readFile(env));
      expect([held.get("GOOGLE_CLIENT_ID"), held.get("GOOGLE_CLIENT_SECRET")]).toEqual([GOOGLE, SECRET]);
    }
    // One recreate per product, not one per fact.
    expect(m.calls.filter((c) => c.at(-2) === "up")).toHaveLength(2);
    expect(`${got.out}${got.err}${m.calls.flat().join(" ")}`).not.toContain(SECRET);
    const dry = await suite(["set", "--values-stdin", "--dry-run", "--json"], { fs: box(""), runner: machine().runner, readStdin: async () => '{"ORG_NAME":"Acme","EMAIL_FROM":"hello@example.com"}' });
    expect(dry.doc).toMatchObject({ dryRun: true, facts: ["ORG_NAME", "EMAIL_FROM"] });
  });

  test("--values-stdin judges every fact before it records any: one bad name or value and nothing is written", async () => {
    const refusal = async (stdin: string, extra: string[] = []) => {
      const fs = box("");
      const got = await suite(["set", ...extra, "--values-stdin", "--yes", "--json"], { fs, runner: machine().runner, readStdin: async () => stdin });
      expect(await fs.readFile(SUITE_ENV_PATH)).toBe("");
      expect(fs.atomicWrites).toHaveLength(0);
      expect(got.code).toBe(2);
      return String(got.doc?.error);
    };
    expect(await refusal("GOOGLE_CLIENT_ID=x")).toContain("stdin is not JSON");
    expect(await refusal('["GOOGLE_CLIENT_ID"]')).toContain("not a JSON object");
    expect(await refusal("{}")).toContain("names no fact");
    expect(await refusal('{"ORG_NAME":7}')).toContain("ORG_NAME is not text");
    expect(await refusal(JSON.stringify({ ORG_NAME: "Acme", CODEFOX_BOX_KEY: "x" }))).toContain("CODEFOX_BOX_KEY is not a shared fact");
    expect(await refusal(JSON.stringify({ ORG_NAME: "Acme", EMAIL_FROM: " " }))).toContain("EMAIL_FROM is blank");
    expect(await refusal(JSON.stringify({ ORG_NAME: "Acme\nAPP_SECRET=x" }))).toContain("cannot hold a line break");
    expect(await refusal(JSON.stringify({ ORG_NAME: "Acme" }), ["ORG_NAME"])).toContain("give no KEY");
  });
});
