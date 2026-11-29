/** The Admin pairing (#735 part 3): a selection with Admin in it leaves every
 * paired product's `.env` pointing at that Admin, with the one feed secret both
 * halves authenticate with — and a selection without Admin leaves each product
 * on its own sign-in. Driven through the real `env-seed` steps over the real
 * env examples, because the pairing is only true if the files say it. */
import { describe, expect, test } from "bun:test";
import { createECDH } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  buildMultiPlan as buildMulti,
  pairingFor,
  suiteOps,
  type MultiPlan,
  type ProductPlanInput,
} from "../../src/commands/init/plan.ts";
import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import { mailOff } from "../../src/commands/init/handover.ts";
import { readEnvValues } from "../../src/env/parse.ts";
import { deriveLinkSecret, LINKS, planLinks } from "../../src/links.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { fakeCtx } from "../support/exec-ctx.ts";
import { planInput } from "../support/plan-inputs.ts";
import { ANSWERS as BASE_ANSWERS, seedOps } from "../support/seed-ops.ts";

const buildMultiPlan = (inputs: readonly ProductPlanInput[], answers: typeof BASE_ANSWERS) =>
  buildMulti(inputs, answers, { box: { vcpu: 8, ramGb: 16, freeDiskGb: 200 } });

const REPO = new URL("../../../../", import.meta.url).pathname;

/** One base domain, so each product's host below is its own subdomain of it. */
const ANSWERS = { ...BASE_ANSWERS, domain: "example.com", adminEmail: "ops@example.com" };

const input = (id: string, envValues: Record<string, string> = {}): ProductPlanInput => planInput(id, { envValues });

/** Run one product's `env-seed` on a fresh box and return the `.env` it wrote. */
async function seeded(
  multi: MultiPlan, inputs: readonly ProductPlanInput[], id: string, existing?: Record<string, string>,
): Promise<Record<string, string>> {
  const manifest = inputs.find((i) => i.manifest.id === id)!.manifest;
  const step = multi.products.find((p) => p.id === id)!.plan.steps.find((s) => s.id === `${id}:env-seed`)!;
  const { ctx, writes } = fakeCtx();
  // The example is staged beside the `.env` this step is about to write.
  ctx.read = async (p: string) => p.endsWith("/.env")
    ? existing ? Object.entries(existing).map(([key, value]) => `${key}=${value}`).join("\n") : null
    : readFileSync(path.join(REPO, manifest.envExample), "utf8");
  await step.execute(ctx);
  const env: Record<string, string> = {};
  // A re-run that changes nothing writes nothing: the file on disk is then the answer.
  const text = writes.at(-1)?.content ?? Object.entries(existing ?? {}).map(([key, value]) => `${key}=${value}`).join("\n");
  for (const line of text.split("\n")) {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (m) env[m[1]!] = m[2]!;
  }
  return env;
}

describe("init pairs products with Admin when both are selected", () => {
  const inputs = [input("fennec"), input("corsac"), input("management")];
  const multi = buildMultiPlan(inputs, ANSWERS);

  test("each product names Admin as its issuer and holds Admin's own feed secret for it", async () => {
    const [fennec, corsac, admin] = await Promise.all([
      seeded(multi, inputs, "fennec"),
      seeded(multi, inputs, "corsac"),
      seeded(multi, inputs, "management"),
    ]);
    expect(fennec.CODEFOX_AUTH_ISSUER).toBe("https://admin.example.com");
    expect(corsac.CODEFOX_AUTH_ISSUER).toBe("https://admin.example.com");
    // The feed's other half: without Admin's origin beside the secret, Corsac and
    // Fennec leave the feed off, and Pampas' env check refuses to parse at all.
    expect(fennec.CODEFOX_AUTH_ORIGIN).toBe("https://admin.example.com");
    expect(corsac.CODEFOX_AUTH_ORIGIN).toBe("https://admin.example.com");
    expect(fennec.CODEFOX_AUTH_FEED_SECRET).toMatch(/^[0-9a-f]{64}$/);
    expect(fennec.CODEFOX_AUTH_FEED_SECRET).toBe(admin.FEED_SECRET_FENNEC!);
    expect(corsac.CODEFOX_AUTH_FEED_SECRET).toBe(admin.FEED_SECRET_CORSAC!);
    // One secret per app, never shared: one product must not read another's feed.
    expect(fennec.CODEFOX_AUTH_FEED_SECRET).not.toBe(corsac.CODEFOX_AUTH_FEED_SECRET);
  });

  test("Admin learns each paired product's origin — what registers its client — and no other", async () => {
    const admin = await seeded(multi, inputs, "management");
    expect(admin.FENNEC_ORIGIN).toBe("https://crm.example.com");
    expect(admin.CORSAC_ORIGIN).toBe("https://sign.example.com");
    expect(admin.PAMPAS_ORIGIN).toBeUndefined();
    expect(admin.APP_ORIGIN).toBe("https://admin.example.com");
  });

  test("Pampas gets the whole feed pair — its env check refuses the secret without Admin's origin", async () => {
    const withPampas = [input("pampas"), input("management")];
    const pampas = await seeded(buildMultiPlan(withPampas, ANSWERS), withPampas, "pampas");
    expect(pampas.CODEFOX_AUTH_FEED_SECRET).toMatch(/^[0-9a-f]{64}$/);
    expect(pampas.CODEFOX_AUTH_ORIGIN).toBe("https://admin.example.com");
    expect(pampas.CODEFOX_AUTH_ISSUER).toBe("https://admin.example.com");
  });
});

describe("standalone stays real (Contract 3)", () => {
  test("Culpeo receives the customer's Admin issuer, gateway and its own shared secret", async () => {
    const inputs = [input("communications"), input("management")];
    const plan = buildMultiPlan(inputs, ANSWERS);
    const app = await seeded(plan, inputs, "communications");
    const admin = await seeded(plan, inputs, "management");
    expect(app.CODEFOX_AUTH_ISSUER).toBe("https://admin.example.com");
    expect(app.CODEFOX_AUTH_ORIGIN).toBe("https://admin.example.com");
    expect(app.CODEFOX_AUTH_FEED_SECRET).toMatch(/^[0-9a-f]{64}$/);
    expect(app.CODEFOX_AUTH_FEED_SECRET).toBe(admin.FEED_SECRET_COMMUNICATIONS);
    expect(admin.COMMUNICATIONS_ORIGIN).toBe("https://agent.example.com");
    expect(pairingFor([input("communications", app), input("management", admin)], "example.com").communications?.CODEFOX_AUTH_FEED_SECRET).toBe(app.CODEFOX_AUTH_FEED_SECRET);
    expect(pairingFor([input("communications")], "example.com")).toEqual({});
  });

  test("Library receives the customer's Admin issuer, origin and its own shared secret", async () => {
    const inputs = [input("library"), input("management")];
    const plan = buildMultiPlan(inputs, ANSWERS);
    const app = await seeded(plan, inputs, "library");
    const admin = await seeded(plan, inputs, "management");
    expect(app.CODEFOX_AUTH_ISSUER).toBe("https://admin.example.com");
    expect(app.CODEFOX_AUTH_ORIGIN).toBe("https://admin.example.com");
    expect(app.CODEFOX_AUTH_FEED_SECRET).toMatch(/^[0-9a-f]{64}$/);
    expect(app.CODEFOX_AUTH_FEED_SECRET).toBe(admin.FEED_SECRET_LIBRARY);
    expect(admin.LIBRARY_ORIGIN).toBe("https://library.example.com");
    // Who manages people is the suite's `people` answer (suite-answers.ts), Admin by default, as for Cape.
    expect(app.PEOPLE_MANAGED_BY).toBe("admin");
    expect(app.ACCESS_ENFORCEMENT).toBe("enforce");
  });

  test("without Admin in the selection nothing is paired and no issuer is written", async () => {
    const inputs = [input("fennec"), input("pampas")];
    expect(pairingFor(inputs, "example.com")).toEqual({});
    const env = await seeded(buildMultiPlan(inputs, ANSWERS), inputs, "fennec");
    expect(env.CODEFOX_AUTH_ISSUER ?? "").toBe("");
    expect(env.CODEFOX_AUTH_ORIGIN ?? "").toBe("");
  });

  test("Arctic alone gets no customer Admin settings", () => {
    expect(pairingFor([input("recall")], "example.com")).toEqual({});
  });

  test("Admin alone pairs nothing", () => {
    expect(pairingFor([input("management")], "example.com")).toEqual({});
  });
});

describe("a re-run never re-keys a pairing that works", () => {
  const held = "a".repeat(64);

  test("Admin's existing secret wins, then the product's", () => {
    expect(
      pairingFor([input("fennec"), input("management", { FEED_SECRET_FENNEC: held })], "example.com").fennec
        ?.CODEFOX_AUTH_FEED_SECRET,
    ).toBe(held);
    expect(
      pairingFor([input("fennec", { CODEFOX_AUTH_FEED_SECRET: held }), input("management")], "example.com").management
        ?.FEED_SECRET_FENNEC,
    ).toBe(held);
  });

  test("a different issuer refuses the pairing instead of writing a mismatched feed", () => {
    expect(() => pairingFor([
      input("fennec", { CODEFOX_AUTH_ISSUER: "https://id.acme.io" }), input("management"),
    ], "example.com")).toThrow("CODEFOX_AUTH_ISSUER conflicts");
    expect(() => seedOps({
      manifest: loadManifest("fennec"),
      current: { CODEFOX_AUTH_ISSUER: "https://id.acme.io" },
      pairing: { CODEFOX_AUTH_ISSUER: "https://admin.example.com", CODEFOX_AUTH_FEED_SECRET: held },
    })).toThrow("CODEFOX_AUTH_ISSUER conflicts");
  });

  test("different non-empty secrets refuse without disclosing either value", () => {
    const other = "b".repeat(64);
    let message = "";
    try {
      pairingFor([input("recall", { CODEFOX_AUTH_FEED_SECRET: other }),
        input("management", { FEED_SECRET_RECALL: held })], "example.com");
    } catch (error) { message = (error as Error).message; }
    expect(message).toContain("CODEFOX_AUTH_FEED_SECRET conflicts");
    expect(message).not.toContain(held);
    expect(message).not.toContain(other);
  });

  test.each([
    ["management", "APP_ORIGIN"], ["management", "RECALL_ORIGIN"],
    ["recall", "CODEFOX_AUTH_ORIGIN"], ["recall", "CODEFOX_AUTH_ISSUER"],
    ["recall", "MEMBERSHIP_ADMIN_URL"], ["recall", "ARCTIC_SIGN_IN_MANAGED_BY"],
  ])("refuses an existing %s %s pointing elsewhere", (id, key) => {
    const inputs = [input("recall"), input("management")];
    inputs.find((i) => i.manifest.id === id)!.facts.envValues[key] = "https://other.example.com";
    expect(() => buildMultiPlan(inputs, ANSWERS)).toThrow(`${key} conflicts`);
  });

  test("matching quoted settings survive; empty quotes are backfilled", () => {
    const pairing = pairingFor([
      input("recall", { CODEFOX_AUTH_FEED_SECRET: `'${held}'`, CODEFOX_AUTH_ISSUER: '"https://admin.example.com" # operator' }),
      input("management", { FEED_SECRET_RECALL: `"${held}" # existing` }),
    ], "example.com");
    const ops = seedOps({ manifest: loadManifest("recall"),
      current: { CODEFOX_AUTH_ISSUER: '""', CODEFOX_AUTH_FEED_SECRET: `"${held}" # existing` },
      pairing: pairing.recall,
    });
    expect(ops).toContainEqual({ key: "CODEFOX_AUTH_ISSUER", value: "https://admin.example.com" });
    expect(ops.some((op) => op.key === "CODEFOX_AUTH_FEED_SECRET")).toBe(false);
  });
});

describe("Arctic customer Admin configuration", () => {
  test("real env seeding pairs the canonical client, owner and feed without changing the edge gate", async () => {
    const inputs = [input("recall"), input("management")];
    const multi = buildMultiPlan(inputs, ANSWERS);
    const arctic = await seeded(multi, inputs, "recall");
    const admin = await seeded(multi, inputs, "management");
    expect(arctic.CODEFOX_AUTH_FEED_SECRET).toBe(admin.FEED_SECRET_RECALL!);
    expect(arctic.CODEFOX_AUTH_ISSUER).toBe(admin.APP_ORIGIN!);
    expect(arctic.CODEFOX_AUTH_ORIGIN).toBe(admin.APP_ORIGIN!);
    expect(admin.RECALL_ORIGIN).toBe(arctic.APP_URL!);
    expect(admin.ARCTIC_ORIGIN).toBeUndefined();
    expect(arctic.ARCTIC_DEPLOYMENT).toBe("selfhost");
    expect(arctic.ACCESS_ENFORCEMENT).toBe("enforce");
    expect(arctic.MEMBERSHIP_ADMIN_URL).toBe(`${admin.APP_ORIGIN}/people`);
    expect(arctic.ARCTIC_SIGN_IN_MANAGED_BY).toBe("Foxden server configuration");
    expect(arctic.ARCTIC_BASIC_AUTH_GATE).not.toBe("off");
    expect(arctic.ADMIN_EMAILS).toBe(ANSWERS.adminEmail!);
    expect(admin.BOOTSTRAP_ADMIN_EMAIL).toBe(ANSWERS.adminEmail!);
    expect(admin.HOME_ORG_ID).toBe("org_example_com");
    const review = JSON.stringify(multi.products.map((p) => p.plan.steps.map((s) => s.preview)));
    expect(review).toContain("keep Arctic self-hosted");
    expect(review).not.toContain(arctic.CODEFOX_AUTH_FEED_SECRET!);
  });

  test("rerunning real env seeding preserves both halves and each app's session secret", async () => {
    const initial = [input("recall"), input("management")];
    const first = buildMultiPlan(initial, ANSWERS);
    const arctic = await seeded(first, initial, "recall");
    const admin = await seeded(first, initial, "management");
    const inputs = [input("recall", arctic), input("management", admin)];
    for (const item of inputs) item.facts.envExists = true;
    const rerun = buildMultiPlan(inputs, ANSWERS);
    const nextArctic = await seeded(rerun, inputs, "recall", arctic);
    const nextAdmin = await seeded(rerun, inputs, "management", admin);
    expect(nextArctic.CODEFOX_AUTH_FEED_SECRET).toBe(arctic.CODEFOX_AUTH_FEED_SECRET!);
    expect(nextAdmin.FEED_SECRET_RECALL).toBe(admin.FEED_SECRET_RECALL!);
    expect(nextArctic.AUTH_SECRET).toBe(arctic.AUTH_SECRET!);
    expect(nextAdmin.APP_SECRET).toBe(admin.APP_SECRET!);
    expect(nextArctic.ARCTIC_DEPLOYMENT).toBe("selfhost");
  });

  test("an existing managed Arctic requires an explicit migration", () => {
    expect(() => pairingFor([input("recall", { ARCTIC_DEPLOYMENT: "managed" }), input("management")], "example.com"))
      .toThrow("ARCTIC_DEPLOYMENT conflicts");
  });

  test.each(["off", "shadow"])("does not silently override an explicit %s access policy", (mode) => {
    expect(() => pairingFor([input("recall", { ACCESS_ENFORCEMENT: mode }), input("management")], "example.com"))
      .toThrow("ACCESS_ENFORCEMENT conflicts");
  });

  test("local invitation admission refuses at planning and at env execution", () => {
    const current = { ARCTIC_ADMISSION: '"members" # existing policy' };
    expect(() => pairingFor([input("recall", current), input("management")], "example.com"))
      .toThrow("ARCTIC_ADMISSION");
    const pairing = pairingFor([input("recall"), input("management")], "example.com");
    expect(() => seedOps({ manifest: loadManifest("recall"), current, pairing: pairing.recall }))
      .toThrow("ARCTIC_ADMISSION");
  });

  test("existing configuration is checked again when executing env-seed", async () => {
    const arctic = input("recall", { FOXDEN_INGRESS: "shared", COMPOSE_PROFILES: "updater", APP_URL: "https://meet.example.com", COMPOSE_FILE: "docker-compose.yml" });
    arctic.facts.envExists = true;
    const multi = buildMultiPlan([arctic, input("management")], ANSWERS);
    const { ctx, writes } = fakeCtx();
    ctx.read = async (p: string) => p.endsWith("/.env")
      ? "FOXDEN_INGRESS=shared\nCOMPOSE_PROFILES=updater\nCODEFOX_AUTH_ISSUER=https://changed.example.com\n" : "";
    const step = multi.products[0]!.plan.steps.find((s) => s.id === "recall:env-seed")!;
    await expect(step.execute(ctx)).rejects.toThrow("CODEFOX_AUTH_ISSUER conflicts");
    expect(writes).toHaveLength(0);
  });

  test("a changed Admin origin is refused at env-seed before it can be overwritten", async () => {
    const admin = input("management");
    admin.facts.envExists = true;
    const multi = buildMultiPlan([input("recall"), admin], ANSWERS);
    const { ctx, writes } = fakeCtx();
    ctx.read = async (p: string) => p.endsWith("/.env") ? "APP_ORIGIN=https://changed.example.com\n" : "";
    const step = multi.products[1]!.plan.steps.find((s) => s.id === "management:env-seed")!;
    await expect(step.execute(ctx)).rejects.toThrow("APP_ORIGIN conflicts");
    expect(writes).toHaveLength(0);
  });

  test("a quoted existing Admin secret reaches the new Arctic as the same effective value", async () => {
    const held = "c".repeat(64);
    const inputs = [input("recall"), input("management", { FEED_SECRET_RECALL: `'${held}' # retained` })];
    const env = await seeded(buildMultiPlan(inputs, ANSWERS), inputs, "recall");
    expect(readEnvValues(`CODEFOX_AUTH_FEED_SECRET=${env.CODEFOX_AUTH_FEED_SECRET}`).get("CODEFOX_AUTH_FEED_SECRET")).toBe(held);
  });
});

describe("who manages Fennec's people, paired with Admin", () => {
  const inputs = [input("fennec"), input("management")];

  test("Admin by default: PEOPLE_MANAGED_BY=admin with the enforce Fennec requires, written into the .env", async () => {
    expect(pairingFor(inputs, "example.com").fennec).toMatchObject({ PEOPLE_MANAGED_BY: "admin", ACCESS_ENFORCEMENT: "enforce" });
    const env = await seeded(buildMultiPlan(inputs, ANSWERS), inputs, "fennec");
    expect(env.PEOPLE_MANAGED_BY).toBe("admin");
    // The example ships `shadow`; Fennec refuses to boot with admin and anything but enforce.
    expect(env.ACCESS_ENFORCEMENT).toBe("enforce");
    expect(env.CODEFOX_AUTH_ISSUER).toBe("https://admin.example.com");
  });

  test("--people own keeps Fennec's own People page and leaves enforcement alone", async () => {
    const env = await seeded(buildMultiPlan(inputs, { ...ANSWERS, people: "own" }), inputs, "fennec");
    expect(env.PEOPLE_MANAGED_BY).toBe("fennec");
    expect(env.ACCESS_ENFORCEMENT).toBe("shadow");
  });

  test("Fennec without Admin: nothing about people is written", async () => {
    const alone = [input("fennec")];
    const env = await seeded(buildMultiPlan(alone, ANSWERS), alone, "fennec");
    expect(env.PEOPLE_MANAGED_BY ?? "").toBe("");
  });

  test("an existing different value is refused with the way to reconcile, never overwritten", () => {
    const run = (envValues: Record<string, string>, people?: string) =>
      () => pairingFor([input("fennec", envValues), input("management")], "example.com", people);
    expect(run({ PEOPLE_MANAGED_BY: "fennec" })).toThrow(/PEOPLE_MANAGED_BY is already set.*--people/);
    expect(run({ ACCESS_ENFORCEMENT: "shadow" })).toThrow("foxden config set ACCESS_ENFORCEMENT enforce --product fennec");
    expect(run({ PEOPLE_MANAGED_BY: "admin" }, "own")).toThrow("PEOPLE_MANAGED_BY is already set, and not to fennec");
    // Agreeing values are not a conflict, and `fennec` never asks anything of enforcement.
    expect(run({ PEOPLE_MANAGED_BY: "admin", ACCESS_ENFORCEMENT: "enforce" })).not.toThrow();
    expect(run({ ACCESS_ENFORCEMENT: "shadow" }, "own")).not.toThrow();
  });
});

describe("products installed together know each other (suite moments, step 0)", () => {
  const ORIGINS = {
    CORSAC_ORIGIN: "https://sign.example.com", PAMPAS_ORIGIN: "https://forms.example.com", CAPE_ORIGIN: "https://calls.example.com",
  };

  test("each product gets the list and every peer's origin, but not its own", async () => {
    const inputs = [input("corsac"), input("pampas"), input("cape")];
    const multi = buildMultiPlan(inputs, ANSWERS);
    for (const id of ["corsac", "pampas", "cape"]) {
      const env = await seeded(multi, inputs, id);
      expect(env.CODEFOX_SUITE).toBe("corsac,pampas,cape");
      const own = `${id.toUpperCase()}_ORIGIN`;
      expect(env[own] ?? "").toBe("");
      for (const [key, origin] of Object.entries(ORIGINS)) if (key !== own) expect(env[key]).toBe(origin);
    }
  });

  test("Admin's origin comes only with the pairing: alone it stops Cape and Pampas booting", async () => {
    const standalone = [input("cape"), input("pampas")];
    const env = await seeded(buildMultiPlan(standalone, ANSWERS), standalone, "cape");
    expect(env.CODEFOX_AUTH_ORIGIN ?? "").toBe("");
    expect(env.CODEFOX_SUITE).toBe("cape,pampas");
    const paired = [input("management"), input("cape")];
    expect((await seeded(buildMultiPlan(paired, ANSWERS), paired, "cape")).CODEFOX_AUTH_ORIGIN).toBe("https://admin.example.com");
  });

  test("the run writes no secret, key or switch that would turn a peer feature on", async () => {
    const inputs = [input("fennec"), input("pampas")];
    const env = await seeded(buildMultiPlan(inputs, ANSWERS), inputs, "fennec");
    expect(env.PAMPAS_ORIGIN).toBe("https://forms.example.com");
    expect(env.CORSAC_API_KEY ?? "").toBe("");
    expect(env.CAPE_DIAL).not.toBe("true");
  });

  test("but the link it wires is written: website leads, Fennec's secret and Pampas' env pairing, with no paste", async () => {
    const inputs = [input("fennec"), input("pampas")];
    const multi = buildMultiPlan(inputs, ANSWERS);
    const fennec = await seeded(multi, inputs, "fennec");
    const pampas = await seeded(multi, inputs, "pampas");
    expect(fennec.WEBSITE_WEBHOOK_SECRET ?? "").toHaveLength(43);
    expect(pampas.FENNEC_WEBSITE_SECRET ?? "").toHaveLength(43);
    expect(pampas.FENNEC_ORIGIN).toBe("https://crm.example.com");
  });

  test("Fennec alone still gets its website webhook secret, derived, so a Pampas added later is wired to it", async () => {
    const alone = [input("fennec")];
    const fennec = await seeded(buildMultiPlan(alone, ANSWERS), alone, "fennec");
    expect(fennec.WEBSITE_WEBHOOK_SECRET ?? "").toHaveLength(43);
    const pampas = LINKS.find((l) => l.id === "pampas->fennec")!;
    const later = planLinks("a".repeat(64), [
      { id: "fennec", env: { WEBSITE_WEBHOOK_SECRET: deriveLinkSecret("a".repeat(64), pampas) }, origin: "https://crm.example.com" },
      { id: "pampas", env: {}, origin: "https://forms.example.com" },
    ]);
    expect(later.reports.find((r) => r.id === "pampas->fennec")!.state).toBe("written");
    expect(later.ops.get("pampas")).toContainEqual({ key: "FENNEC_WEBSITE_SECRET", value: deriveLinkSecret("a".repeat(64), pampas) });
    // One set by hand is kept.
    const held = { WEBSITE_WEBHOOK_SECRET: "h".repeat(40) };
    const kept = [planInput("fennec", { envExists: true, envValues: held })];
    expect((await seeded(buildMultiPlan(kept, ANSWERS), kept, "fennec", held)).WEBSITE_WEBHOOK_SECRET).toBe("h".repeat(40));
  });

  test("a registry mirror given to init is written into the product's .env, and one already there is kept", async () => {
    const base = planInput("fennec");
    const mirrored = [{ ...base, options: { ...base.options, registry: "mirror.example.com/codefox-technologies" } }];
    expect((await seeded(buildMultiPlan(mirrored, ANSWERS), mirrored, "fennec")).CRM_REGISTRY).toBe("mirror.example.com/codefox-technologies");
    const held = { CRM_REGISTRY: "own.example.com/org" };
    const kept = [{ ...planInput("fennec", { envExists: true, envValues: held }), options: { ...base.options, registry: "mirror.example.com/codefox-technologies" } }];
    expect((await seeded(buildMultiPlan(kept, ANSWERS), kept, "fennec", held)).CRM_REGISTRY).toBe("own.example.com/org");
    expect((await seeded(buildMultiPlan([base], ANSWERS), [base], "fennec")).CRM_REGISTRY ?? "").toBe("");
  });

  test("a single product is told nothing", () => {
    expect(suiteOps("cape", {}, { cape: { installDir: "/opt/cape", origin: "https://calls.example.com" } })).toEqual([]);
  });

  test("a value set by hand is kept, the list only grows, and a product from an earlier run is named without an address", () => {
    const peers = {
      cape: { installDir: "/opt/cape", origin: "https://calls.example.com" },
      corsac: { installDir: "/opt/corsac", origin: "https://sign.example.com" },
    };
    const ops = suiteOps("cape", { CORSAC_ORIGIN: "https://own.example.org", CODEFOX_SUITE: "pampas" }, peers, ["fennec"]);
    expect(ops).toEqual([{ key: "CODEFOX_SUITE", value: "pampas,cape,corsac,fennec" }]);
  });

  describe("a product added to a box tells the ones already there, and learns where they are", () => {
    const fennec = loadManifest("fennec");
    const fennecEnv = "APP_ORIGIN=https://crm.example.com\nCODEFOX_SUITE=fennec,management\nCORSAC_ORIGIN=https://own.example.org\nCOMPOSE_FILE=docker-compose.deploy.yml\n";
    const inputs = [input("pampas")];
    const multi = buildMulti(inputs, ANSWERS, { box: { vcpu: 8, ramGb: 16, freeDiskGb: 200 }, installedShared: [fennec] });

    test("the new product names the installed ones and reads their address from their own .env", async () => {
      const pampas = inputs[0]!.manifest;
      const { ctx, writes } = fakeCtx({ [`${fennec.installDir}/.env`]: fennecEnv });
      ctx.read = async (p: string) => p === `${fennec.installDir}/.env` ? fennecEnv : p.endsWith("/.env") ? null : readFileSync(path.join(REPO, pampas.envExample), "utf8");
      await multi.products[0]!.plan.steps.find((s) => s.id === "pampas:env-seed")!.execute(ctx);
      const env = Object.fromEntries(readEnvValues(writes.at(-1)!.content));
      expect(env.CODEFOX_SUITE).toBe("fennec,pampas");
      expect(env.FENNEC_ORIGIN).toBe("https://crm.example.com");
    });

    test("the installed one gets the new product in its list and its origin, keeps what it set, and is recreated", async () => {
      expect(multi.siblingSteps.map((s) => s.id)).toEqual(["fennec:suite"]);
      const { ctx, writes, mutations, files } = fakeCtx({ [`${fennec.installDir}/.env`]: fennecEnv });
      expect(await multi.siblingSteps[0]!.execute(ctx)).toMatchObject({ changed: true });
      const env = Object.fromEntries(readEnvValues(writes.at(-1)!.content));
      expect(env.CODEFOX_SUITE).toBe("fennec,management,pampas");
      expect(env.PAMPAS_ORIGIN).toBe("https://forms.example.com");
      expect(env.CORSAC_ORIGIN).toBe("https://own.example.org");
      expect(writes.at(-1)!.mode).toBe(0o600);
      expect(mutations.at(-1)!.argv.slice(-2)).toEqual(["up", "-d"]);
      expect(mutations.at(-1)!.argv).toContain(`${fennec.installDir}/docker-compose.deploy.yml`);

      // Run again: it already knows, so nothing is written and nothing restarts.
      const again = fakeCtx({ [`${fennec.installDir}/.env`]: files[`${fennec.installDir}/.env`]! });
      expect(await multi.siblingSteps[0]!.execute(again.ctx)).toMatchObject({ changed: false });
      expect(again.writes).toEqual([]);
      expect(again.mutations).toEqual([]);
    });

    test("a product this run installs is not its own sibling", () => {
      const both = buildMulti([input("fennec"), input("pampas")], ANSWERS, { box: { vcpu: 8, ramGb: 16, freeDiskGb: 200 }, installedShared: [fennec] });
      expect(both.siblingSteps).toEqual([]);
    });
  });

  test("what is written reaches the container in the products that pass .env by name", () => {
    const composes = { corsac: "products/corsac/compose.prod.yaml", pampas: "products/pampas/docker-compose.deploy.yml", cape: "products/cape/docker-compose.deploy.yml" };
    for (const [id, file] of Object.entries(composes)) {
      const compose = readFileSync(path.join(REPO, file), "utf8");
      const peers = Object.fromEntries(SUITE_APPS.filter((a) => a.id !== "pulse" && a.id !== "library" && a.id !== "management")
        .map((a) => [a.id, { installDir: "/x", origin: "https://x.example.com" }]));
      for (const { key } of suiteOps(id, {}, peers)) expect(compose, `${id} never passes ${key}`).toMatch(new RegExp(`^\\s+${key}:`, "m"));
    }
  });
});

/** FL-25: the Resend sender and key `init` asks for Admin used to reach Admin alone, and the hand-over then said mail
 * was off everywhere else and asked for the two again. They now reach every product that sends, as `email set` would. */
describe("init hands Admin's Resend answer to every product that sends mail", () => {
  const RESEND = { resendFromEmail: "Acme <hello@example.com>", resendApiKey: "re_INITANSWER0123456789abcd" };
  const inputs = [input("corsac"), input("pampas"), input("library"), input("management")];

  test("each takes the key and the sender under its own names, the switch turned; the hand-over says nothing is off", async () => {
    const multi = buildMultiPlan(inputs, { ...ANSWERS, ...RESEND });
    const [corsac, pampas, library, admin] = await Promise.all([
      seeded(multi, inputs, "corsac"),
      seeded(multi, inputs, "pampas"),
      seeded(multi, inputs, "library"),
      seeded(multi, inputs, "management"),
    ]);
    expect([corsac.RESEND_API_KEY, corsac.EMAIL_FROM, corsac.EMAIL_BACKEND]).toEqual([RESEND.resendApiKey, RESEND.resendFromEmail, "resend"]);
    expect([pampas.RESEND_API_KEY, pampas.EMAIL_FROM, pampas.EMAIL_BACKEND]).toEqual([RESEND.resendApiKey, RESEND.resendFromEmail, "resend"]);
    expect([library.RESEND_API_KEY, library.LIBRARY_EMAIL_FROM]).toEqual([RESEND.resendApiKey, RESEND.resendFromEmail]);
    expect([admin.RESEND_API_KEY, admin.RESEND_FROM_EMAIL]).toEqual([RESEND.resendApiKey, RESEND.resendFromEmail]);
    for (const [id, env] of [["corsac", corsac], ["pampas", pampas], ["library", library]] as const) {
      expect(mailOff(loadManifest(id), env)).toBe(false);
    }
  });

  test("with no answer nothing is written, and a product with a key of its own keeps it", async () => {
    const without = buildMultiPlan(inputs, ANSWERS);
    expect((await seeded(without, inputs, "pampas")).RESEND_API_KEY).toBeUndefined();
    const held = { BASE_URL: "https://forms.example.com", RESEND_API_KEY: "re_PAMPASOWN0123456789abcdef", EMAIL_BACKEND: "resend" };
    const rerun = [planInput("pampas", { envExists: true, envValues: held }), input("management")];
    const own = await seeded(buildMultiPlan(rerun, { ...ANSWERS, ...RESEND }), rerun, "pampas", held);
    expect(own.RESEND_API_KEY).toBe("re_PAMPASOWN0123456789abcdef");
  });
});

/** FL-25: Fennec's web push needs a VAPID pair, which nothing minted, so push was off on every fresh box. */
describe("init mints Fennec's web-push key pair", () => {
  test("a P-256 pair in web-push's format, the installer as its contact; a pair already there is kept", async () => {
    const inputs = [input("fennec"), input("corsac")];
    const multi = buildMultiPlan(inputs, ANSWERS);
    const fennec = await seeded(multi, inputs, "fennec");
    const pub = Buffer.from(fennec.VAPID_PUBLIC_KEY!, "base64url");
    const priv = Buffer.from(fennec.VAPID_PRIVATE_KEY!, "base64url");
    expect([pub.length, pub[0], priv.length]).toEqual([65, 4, 32]);
    // The public key is the private scalar's own point, so web-push signs with what browsers subscribed to.
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(priv);
    expect(ecdh.getPublicKey().equals(pub)).toBe(true);
    expect(fennec.VAPID_SUBJECT).toBe("mailto:ops@example.com");
    expect((await seeded(multi, inputs, "corsac")).VAPID_PUBLIC_KEY).toBeUndefined();

    const held = { APP_ORIGIN: "https://crm.example.com", VAPID_PUBLIC_KEY: "BOwn", VAPID_PRIVATE_KEY: "own" };
    const rerun = [planInput("fennec", { envExists: true, envValues: held })];
    const kept = await seeded(buildMultiPlan(rerun, ANSWERS), rerun, "fennec", held);
    expect([kept.VAPID_PUBLIC_KEY, kept.VAPID_PRIVATE_KEY]).toEqual(["BOwn", "own"]);
  });
});
