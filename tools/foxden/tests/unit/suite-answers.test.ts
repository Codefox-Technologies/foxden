/** The suite-wide people and AI answers (`init/suite-answers.ts`): what each product gets, what it is left without and
 * why, and that an existing value is never replaced. Driven through the real manifests and the real `env-seed` step. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { buildMultiPlan, buildPlan, type ProductPlanInput } from "../../src/commands/init/plan.ts";
import { aiFor, aiModeOf, peopleFor, peopleKeyOf, usesAdminAi } from "../../src/commands/init/suite-answers.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { adminConnectionGaps, isAdminConnected } from "@codefox/shared/ai/mode.ts";
import { PEOPLE_KEYS } from "@codefox/shared/contracts/config-state.ts";
import { settingsSummary, contractKeys } from "../../src/suite-record.ts";
import { fakeCtx } from "../support/exec-ctx.ts";
import { planInput } from "../support/plan-inputs.ts";
import { ANSWERS as BASE } from "../support/seed-ops.ts";

const ANSWERS = { ...BASE, domain: "example.com", adminEmail: "ops@example.com" };
const BOX = { box: { vcpu: 8, ramGb: 16, freeDiskGb: 200 } };
const input = (id: string, envValues: Record<string, string> = {}): ProductPlanInput => planInput(id, { envValues });
const ids = (...p: string[]) => p.map((id) => input(id));

describe("people across products", () => {
  test("which products have a people key, and Arctic, Admin and Library as the named exceptions", () => {
    const keys = Object.fromEntries(["fennec", "corsac", "pampas", "cape", "library", "communications", "recall", "management"].map((id) => [id, peopleKeyOf(loadManifest(id))]));
    expect(keys).toEqual({
      fennec: "PEOPLE_MANAGED_BY", corsac: "PEOPLE_MANAGED_BY", pampas: "PEOPLE_MANAGED_BY", cape: "PEOPLE_MANAGED_BY",
      library: "PEOPLE_MANAGED_BY", communications: "STAFF_MANAGED_BY", recall: null, management: null,
    });
  });

  test("Admin's Setup page asks exactly the products the installer can hand over, by the same key", () => {
    for (const id of ["fennec", "corsac", "pampas", "cape", "library", "communications", "recall", "management", "pulse"] as const) {
      expect([id, PEOPLE_KEYS[id] ?? null]).toEqual([id, peopleKeyOf(loadManifest(id))]);
    }
  });

  const paired = (...p: string[]) => new Set(p);

  test("admin writes the product's own key, with enforce wherever the product reads ACCESS_ENFORCEMENT", () => {
    const out = peopleFor(ids("corsac", "pampas", "cape", "library", "communications"), "admin", paired("corsac", "pampas", "cape", "library", "communications"));
    expect(out.keys.corsac).toEqual({ PEOPLE_MANAGED_BY: "admin", ACCESS_ENFORCEMENT: "enforce" });
    expect(out.keys.pampas).toEqual({ PEOPLE_MANAGED_BY: "admin", ACCESS_ENFORCEMENT: "enforce" });
    expect(out.keys.cape).toEqual({ PEOPLE_MANAGED_BY: "admin", ACCESS_ENFORCEMENT: "enforce" });
    expect(out.keys.library).toEqual({ PEOPLE_MANAGED_BY: "admin", ACCESS_ENFORCEMENT: "enforce" });
    // Culpeo's key is its own word, and short of enforce a person Admin removed or suspended keeps working there.
    expect(out.keys.communications).toEqual({ STAFF_MANAGED_BY: "admin", ACCESS_ENFORCEMENT: "enforce" });
  });

  test("through the plan: a fresh Culpeo .env says enforce, over the shadow its example carries", async () => {
    const inputs = ids("communications", "management");
    const culpeo = buildMultiPlan(inputs, ANSWERS, BOX).products.find((p) => p.id === "communications")!;
    const { ctx, writes } = fakeCtx();
    ctx.read = async (p: string) => (p.endsWith("/.env") ? null : readFileSync(new URL(`../../../../${inputs[0]!.manifest.envExample}`, import.meta.url).pathname, "utf8"));
    await culpeo.plan.steps.find((s) => s.id === "communications:env-seed")!.execute(ctx);
    const env = writes.at(-1)?.content ?? "";
    expect(env).toMatch(/^STAFF_MANAGED_BY=admin$/m);
    expect(env).toMatch(/^ACCESS_ENFORCEMENT=enforce$/m);
  });

  test("own writes nothing: a blank key already means the product's own People page", () => {
    expect(peopleFor(ids("corsac", "communications"), "own", paired("corsac", "communications")).keys).toEqual({});
  });

  test("a product the run does not pair is skipped with why; Arctic says there is nothing to choose", () => {
    const out = peopleFor(ids("library", "recall"), "admin", paired());
    expect(out.keys).toEqual({});
    expect(out.notes.library!.join(" ")).toContain("not paired with Admin by this installer");
    expect(out.notes.recall!.join(" ")).toContain("MEMBERSHIP_ADMIN_URL");
  });

  test("an existing people value, or a shadow ACCESS_ENFORCEMENT, is kept and named", () => {
    const out = peopleFor(
      [input("corsac", { PEOPLE_MANAGED_BY: "corsac" }), input("pampas", { ACCESS_ENFORCEMENT: "shadow" }), input("cape", { PEOPLE_MANAGED_BY: "'admin' # mine" })],
      "admin", paired("corsac", "pampas", "cape"),
    );
    expect(out.keys).toEqual({});
    expect(out.notes.corsac!.join(" ")).toContain("already corsac");
    expect(out.notes.pampas!.join(" ")).toContain("ACCESS_ENFORCEMENT is shadow");
    expect(out.notes.cape!.join(" ")).toContain("already admin");
  });

  test("Fennec is not this module's: pairingFor writes it", () => {
    expect(peopleFor(ids("fennec"), "admin", paired("fennec")).keys).toEqual({});
  });

  test("through the plan: every paired product's .env says admin, and a re-run changes nothing", async () => {
    const inputs = ids("fennec", "corsac", "pampas", "cape", "library", "management");
    const multi = buildMultiPlan(inputs, ANSWERS, BOX);
    const preview = JSON.stringify(multi.products.map((p) => p.plan.steps.map((s) => s.preview)));
    expect(preview).toContain("set PEOPLE_MANAGED_BY, ACCESS_ENFORCEMENT from your answers");
    const own = buildMultiPlan(inputs, { ...ANSWERS, people: "own" }, BOX);
    expect(JSON.stringify(own.products.map((p) => p.plan.steps.map((s) => s.preview)))).not.toContain("set PEOPLE_MANAGED_BY");
  });
});

describe("the shared Admin-connected predicate", () => {
  test("names what is missing, never values; Admin's origin may come from the apex", () => {
    expect(adminConnectionGaps({}, ["CODEFOX_AUTH_FEED_SECRET"])).toEqual(["CODEFOX_AUTH_FEED_SECRET", "CODEFOX_AUTH_ORIGIN"]);
    expect(adminConnectionGaps({ CODEFOX_AUTH_FEED_SECRET: "s", CODEFOX_AUTH_ORIGIN: "https://admin.example.com" }, ["CODEFOX_AUTH_FEED_SECRET"])).toEqual([]);
    expect(isAdminConnected({ CODEFOX_AUTH_FEED_SECRET: "s", CODEFOX_APEX: "example.com" }, ["CODEFOX_AUTH_FEED_SECRET"])).toBe(true);
    expect(isAdminConnected({ CODEFOX_AUTH_FEED_SECRET: "  ", CODEFOX_APEX: "example.com" }, ["CODEFOX_AUTH_FEED_SECRET"])).toBe(false);
    // A parsed schema with numbers and undefineds reads the same.
    expect(isAdminConnected({ CODEFOX_AUTH_FEED_SECRET: "s", CODEFOX_APEX: undefined, PORT: 3000 }, ["CODEFOX_AUTH_FEED_SECRET"])).toBe(false);
  });
});

describe("AI", () => {
  const KEY = "sk-ant-secret";
  const RETIRED = /^(AI_API_KEY|ANTHROPIC_API_KEY|AI_MODEL_FAST|AI_MODEL_BEST|AI_PROVIDER|AI_BASE_URL)=\S/m;

  test("the mode: said, else a key means key, else Admin's gateway", () => {
    expect(aiModeOf({})).toBe("gateway");
    expect(aiModeOf({ aiApiKey: KEY })).toBe("key");
    expect(aiModeOf({ aiMode: "off", aiApiKey: "" })).toBe("off");
  });

  test("which products' AI rides Admin's gateway is read off the manifests", () => {
    const using = ["fennec", "cape", "corsac", "pampas", "library", "communications", "recall", "management"].filter((id) => usesAdminAi(loadManifest(id)));
    expect(using).toEqual(["fennec", "cape", "corsac", "pampas", "library", "communications", "recall"]);
  });

  test("gateway and off write nothing; a key under off, or key without a key, is refused with the flag", () => {
    expect(aiFor(ids("fennec"), { ...ANSWERS, aiMode: "gateway" }).keys).toEqual({});
    expect(aiFor(ids("fennec"), { ...ANSWERS, aiMode: "off" }).keys).toEqual({});
    expect(() => aiFor(ids("fennec"), { ...ANSWERS, aiMode: "off", aiApiKey: KEY })).toThrow("choose one");
    expect(() => aiFor(ids("fennec"), { ...ANSWERS, aiMode: "key" })).toThrow("--ai-api-key-file");
  });

  test("without Admin, AI is off and says so; a product already connected to an Admin says nothing", () => {
    const out = aiFor(
      [input("fennec"), input("pampas", { CODEFOX_AUTH_FEED_SECRET: "s", CODEFOX_AUTH_ORIGIN: "https://admin.example.com" })],
      ANSWERS,
    );
    expect(out.keys).toEqual({});
    expect(out.notes.fennec!.join(" ")).toContain("AI: off until Fennec is connected to Codefox Admin");
    expect(out.notes.pampas).toBeUndefined();
    // Said off, nothing to say.
    expect(aiFor(ids("fennec"), { ...ANSWERS, aiMode: "off" }).notes).toEqual({});
  });

  test("a key never reaches a product: without Admin in the install it is refused, not written", () => {
    expect(() => aiFor(ids("fennec", "cape", "corsac"), { ...ANSWERS, aiApiKey: KEY })).toThrow("held only by Codefox Admin's gateway");
  });

  test("with Admin in the install a key feeds the gateway under its vendor's variable; the products get nothing", () => {
    const out = aiFor(ids("fennec", "management"), { ...ANSWERS, aiApiKey: KEY });
    expect(out.keys).toEqual({ management: { ANTHROPIC_API_KEY: KEY } });
    expect(out.notes.fennec!.join(" ")).toContain("Admin's gateway");
    expect(aiFor(ids("management"), { ...ANSWERS, aiApiKey: "sk-proj-abc" }).keys.management).toEqual({ OPENAI_API_KEY: "sk-proj-abc" });
    expect(aiFor(ids("management"), { ...ANSWERS, aiApiKey: "gsk_abc" }).keys.management).toEqual({ GROQ_API_KEY: "gsk_abc" });
    expect(() => aiFor(ids("management"), { ...ANSWERS, aiApiKey: "sk-abc" })).not.toThrow();
    expect(() => aiFor(ids("management"), { ...ANSWERS, aiApiKey: "unplaceable" })).toThrow("cannot be told from its shape");
    // Admin already holding the vendor's key keeps it.
    const kept = aiFor([input("management", { ANTHROPIC_API_KEY: "sk-ant-existing" })], { ...ANSWERS, aiApiKey: KEY });
    expect(kept.keys).toEqual({});
    expect(kept.notes.management!.join(" ")).toContain("ANTHROPIC_API_KEY is already set; kept");
  });

  test("through the plan: a product's env step writes no AI key or model, and a leftover line is left as the operator wrote it", async () => {
    const run = async (envValues: Record<string, string>) => {
      const fennec = input("fennec", envValues);
      fennec.facts.envExists = Object.keys(envValues).length > 0;
      const plan = buildPlan(fennec.manifest, ANSWERS, fennec.facts, fennec.options);
      const { ctx, writes } = fakeCtx();
      ctx.read = async (p: string) => (p.endsWith("/.env") ? (fennec.facts.envExists ? Object.entries(envValues).map(([k, v]) => `${k}=${v}`).join("\n") : null) : readExample(fennec.manifest.envExample));
      await plan.steps.find((s) => s.id === "env-seed")!.execute(ctx);
      return writes.at(-1)?.content ?? "";
    };
    const readExample = (rel: string) => readFileSync(new URL(`../../../../${rel}`, import.meta.url).pathname, "utf8");
    expect(await run({})).not.toMatch(RETIRED);
    const legacy = await run({ ANTHROPIC_API_KEY: "sk-ant-existing", ADMIN_EMAIL: "x" });
    expect(legacy).toContain("ANTHROPIC_API_KEY=sk-ant-existing");
    expect(legacy).not.toMatch(/^AI_API_KEY=\S/m);
  });
});

describe("the setting summary: AI is on only through Admin's gateway", () => {
  const fennec = loadManifest("fennec");
  const product = (env: Record<string, string>) => [{ id: "fennec", name: "Fennec", contract: contractKeys(fennec), env }];
  test("a leftover vendor key never turns AI on; Admin connected does", () => {
    const models = { AI_MODEL_FAST: "fast-model", AI_MODEL_BEST: "best-model" };
    expect(settingsSummary(product({})).on).not.toContain("AI");
    expect(settingsSummary(product({ AI_API_KEY: "sk-ant-x", ...models })).on).not.toContain("AI");
    expect(settingsSummary(product({ ANTHROPIC_API_KEY: "sk-ant-x", ...models })).on).not.toContain("AI");
    expect(settingsSummary(product({ CODEFOX_AUTH_ORIGIN: "https://admin.x", CODEFOX_AUTH_FEED_SECRET: "s" })).on).toContain("AI");
  });
});
