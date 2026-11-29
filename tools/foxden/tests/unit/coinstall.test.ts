/** Execute the combined plan against the injected ports. Docker, DNS and app
 * readiness are simulated here; this is not live-server acceptance evidence. */
import { describe, expect, test } from "bun:test";
import { buildMultiPlan, buildPlan, INGRESS_DIR } from "../../src/commands/init/plan.ts";
import { combinedCapacity } from "../../src/commands/init/capacity.ts";
import { readEnvValues } from "../../src/env/parse.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { installedManifest } from "../../src/stack/ingress-topology.ts";
import { fakeCtx } from "../support/exec-ctx.ts";
import { planInput } from "../support/plan-inputs.ts";
import { ANSWERS as BASE } from "../support/seed-ops.ts";

const answers = { ...BASE, domain: "example.com", adminEmail: "ops@example.com", basicAuthUser: "arctic", basicAuthPass: "test-pass" };
const box = { vcpu: 8, ramGb: 16, freeDiskGb: 200 };
const hash = "$2a$14$" + "a".repeat(53);
const recall = loadManifest("recall");
const admin = loadManifest("management");
const fennec = loadManifest("fennec");
const inputs = () => [planInput(recall), planInput(fennec), planInput(admin)];
const values = (text: string) => Object.fromEntries(readEnvValues(text));

async function installed() {
  const plan = buildMultiPlan(inputs(), answers, { box });
  const fake = fakeCtx({}, { fetchImpl: (async () => Response.json({ ok: true, version: "test" })) as unknown as typeof fetch });
  const mutate = fake.ctx.mutate;
  fake.ctx.mutate = async (argv, opts) => {
    const result = await mutate(argv, opts);
    return argv.includes("hash-password") ? { ...result, stdout: hash } : result;
  };
  for (const step of [plan.firewallStep, ...plan.products.flatMap((p) => p.plan.steps), ...plan.ingressSteps!]) {
    await step.execute(fake.ctx);
  }
  return { ...fake, plan };
}

describe("combined capacity", () => {
  test("reserve sibling floors before allocating Arctic, independently of selection order", () => {
    for (const manifests of [[recall, fennec, admin], [admin, fennec, recall]]) {
      const assessed = combinedCapacity(manifests, box);
      expect(assessed.verdict).not.toBe("refuse");
      expect(assessed.products.find((p) => p.id === "recall")!.tier.id).toBe("personal");
      expect(assessed.totals.vcpu).toBe(8);
    }
  });
  test("refuse insufficient or unknown resources; do not assume eight bots on a large fresh box", () => {
    expect(combinedCapacity([recall, admin], { ...box, vcpu: 3 }).verdict).toBe("refuse");
    expect(() => combinedCapacity([recall, admin], { ...box, ramGb: null })).toThrow("measured");
    expect(combinedCapacity([recall, admin], { ...box, vcpu: 32, ramGb: 64 }).products[0]!.tier.id).toBe("fleet");
  });
  test("existing data is not charged against free disk a second time", () => {
    const assessed = combinedCapacity([recall, admin], { ...box, freeDiskGb: 3 },
      { COMPOSE_FILE: "docker-compose.yml:docker-compose.single-bot.yml" }, ["recall", "management"]);
    expect(assessed.verdict).not.toBe("refuse");
    expect(assessed.totals.diskGb).toBe(recall.sizing.headroomGb + admin.sizing.headroomGb);
  });
  test.each(["", "docker-compose.yml:custom.yml", "docker-compose.yml:docker-compose.single-bot.yml:docker-compose.two-bot.yml"])("ambiguous recorded capacity refuses: %s", (files) => {
    expect(() => combinedCapacity([recall, admin], box, { COMPOSE_FILE: files })).toThrow("supported capacity");
  });
  test("recorded Arctic capacity cannot shrink to fit a newly selected product", () => {
    const assessed = combinedCapacity([recall, admin], { ...box, vcpu: 6 }, { COMPOSE_FILE: "docker-compose.yml" });
    expect(assessed.verdict).toBe("refuse");
    expect(assessed.products[0]!.tier.id).toBe("fleet");
  });
});

describe("combined installation orchestration", () => {
  test("full plan writes separate paired apps, one TLS owner and the allocated bot overlay", async () => {
    const { files, mutations, writes, plan } = await installed();
    const arctic = values(files[`${recall.installDir}/.env`]!);
    const management = values(files[`${admin.installDir}/.env`]!);
    expect(arctic.FOXDEN_INGRESS).toBe("shared");
    expect(arctic.COMPOSE_PROFILES).toBe("updater");
    expect(arctic.COMPOSE_FILE).toContain("docker-compose.two-bot.yml");
    expect(arctic.APP_URL).toBe("https://meet.example.com");
    expect(files[`${recall.installDir}/.foxden-calendar-sync.conf`]).toContain('url = "http://127.0.0.1:3000/api/cron/calendar-sync"');
    expect(management.RECALL_ORIGIN).toBe(arctic.APP_URL!);
    expect(management.FEED_SECRET_RECALL).toBe(arctic.CODEFOX_AUTH_FEED_SECRET!);
    expect(arctic.AUTH_SECRET).not.toBe(management.APP_SECRET!);
    const caddy = files[`${INGRESS_DIR}/Caddyfile`]!;
    for (const host of ["meet.example.com", "crm.example.com", "admin.example.com"]) expect(caddy).toContain(`${host} {`);
    expect(caddy).toContain("basic_auth");
    expect(caddy).toContain("127.0.0.1:6080");
    expect(caddy).not.toContain("8787");
    expect(writes.find((w) => w.path === `${INGRESS_DIR}/Caddyfile`)!.mode).toBe(0o600);
    const arcticCompose = mutations.filter((m) => m.argv.includes(recall.installDir) && m.argv.includes("compose"));
    expect(arcticCompose.length).toBeGreaterThan(0);
    for (const call of arcticCompose) {
      expect(call.argv).not.toContain("tls");
      expect(call.argv).toContain(`${recall.installDir}/docker-compose.two-bot.yml`);
    }
    expect(mutations.filter((m) => m.argv[0] === "ufw" && m.argv.includes("enable"))).toHaveLength(1);
    expect(JSON.stringify(plan)).not.toContain(hash);
  });

  test("rerun preserves capacity and pairing, even on a larger server", async () => {
    const { files, ctx } = await installed();
    const again = inputs().map((i) => ({ ...i, facts: { ...i.facts, envExists: true, envValues: values(files[`${i.manifest.installDir}/.env`]!) } }));
    const before = values(files[`${recall.installDir}/.env`]!);
    const plan = buildMultiPlan(again, answers, { box: { ...box, vcpu: 32, ramGb: 64 } });
    for (const p of plan.products) await p.plan.steps.find((s) => s.id.endsWith(":env-seed"))!.execute(ctx);
    const after = values(files[`${recall.installDir}/.env`]!);
    expect(after.COMPOSE_FILE).toBe(before.COMPOSE_FILE!);
    expect(after.CODEFOX_AUTH_FEED_SECRET).toBe(before.CODEFOX_AUTH_FEED_SECRET!);
    expect(after.AUTH_SECRET).toBe(before.AUTH_SECRET!);
    expect(after.COMPOSE_PROFILES).toBe("updater");
  });

  test("adding a product preserves the unselected Arctic route and reserves its capacity", async () => {
    const { files, ctx } = await installed();
    const envValues = values(files[`${recall.installDir}/.env`]!);
    const plan = buildMultiPlan([planInput("pampas")], { ...answers, domain: "another.example.com" }, {
      box: { ...box, vcpu: 10, ramGb: 24 }, installedShared: [admin, fennec], installedArctic: { manifest: recall, envValues },
    });
    for (const step of plan.ingressSteps!) await step.execute(ctx);
    const caddy = files[`${INGRESS_DIR}/Caddyfile`]!;
    expect(caddy).toContain("meet.example.com {");
    expect(caddy).toContain("admin.example.com {");
    expect(caddy).toContain("forms.another.example.com {");
    expect(() => buildMultiPlan([planInput("pampas")], answers, {
      box, installedShared: [admin, fennec], installedArctic: { manifest: recall, envValues },
    })).toThrow("cannot carry");
  });

  test("refuse an existing standalone stack, contradictory profiles, and unknown layouts", () => {
    for (const envValues of [{}, { COMPOSE_PROFILES: "updater" }, { FOXDEN_INGRESS: "shared", COMPOSE_PROFILES: "tls,updater" }] as Record<string, string>[]) {
      const selected = [planInput(recall, { envExists: true, envValues }), planInput(admin)];
      expect(() => buildMultiPlan(selected, answers, { box })).toThrow();
    }
    expect(() => installedManifest(recall, { FOXDEN_INGRESS: "typo" })).toThrow("unknown");
    expect(installedManifest(recall, {}).ingress.mode).toBe("self");
  });

  test("a rerun cannot rename Arctic or force-replace its shared configuration", async () => {
    const { files } = await installed();
    const arctic = planInput(recall, { envExists: true, envValues: values(files[`${recall.installDir}/.env`]!) });
    expect(() => buildMultiPlan([arctic, planInput(admin)], { ...answers, domain: "changed.example.com" }, { box }))
      .toThrow("recorded APP_URL");
    arctic.options.force = true;
    expect(() => buildMultiPlan([arctic, planInput(admin)], answers, { box })).toThrow("--force");
  });

  test("standalone init cannot change a shared installation back to its private edge", () => {
    const i = planInput(recall, { envExists: true, envValues: { FOXDEN_INGRESS: "shared" } });
    expect(() => buildPlan(i.manifest, answers, i.facts, i.options)).toThrow("combined selection");
  });

  test("refuse a configuration that appeared after the fresh plan", async () => {
    const plan = buildMultiPlan(inputs(), answers, { box });
    const { ctx, writes } = fakeCtx({ [`${recall.installDir}/.env`]: "AUTH_SECRET=someone-else" });
    const step = plan.products[0]!.plan.steps.find((s) => s.id.endsWith(":env-seed"))!;
    await expect(step.execute(ctx)).rejects.toThrow("appeared after planning");
    expect(writes).toHaveLength(0);
  });
});
