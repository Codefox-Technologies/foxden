/** Product links wired from one box key: the derivation, the planner's keep-what-you-set rule, the box key file, and
 * `init` writing both halves through the real env-seed steps over the real env examples. */
import { describe, expect, test } from "bun:test";
import { hkdfSync } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildMultiPlan, type ProductPlanInput } from "../../src/commands/init/plan.ts";
import { readEnvValues } from "../../src/env/parse.ts";
import { BOX_KEY_PATH, deriveLinkSecret, ensureBoxKey, LINKS, planLinks, type LinkProduct } from "../../src/links.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { fakeCtx } from "../support/exec-ctx.ts";
import { planInput } from "../support/plan-inputs.ts";
import { ANSWERS as BASE_ANSWERS } from "../support/seed-ops.ts";

const KEY = "a".repeat(64);
const REPO = new URL("../../../../", import.meta.url).pathname;
const [ARCTIC, CORSAC, CAPE] = LINKS;

const product = (id: string, env: Record<string, string> = {}, origin: string | null = `https://${id}.example.com`): LinkProduct => ({ id, env, origin });

describe("deriveLinkSecret", () => {
  test("is HKDF-SHA256 over the box key, one info string per link and direction", () => {
    const expected = Buffer.from(hkdfSync("sha256", KEY, "foxden/links/v1", "arctic->fennec", 32)).toString("base64url");
    expect(deriveLinkSecret(KEY, ARCTIC!)).toBe(expected);
    expect(expected).toHaveLength(43);
  });

  test("no two links share a secret, and another box key gives another secret", () => {
    const secrets = LINKS.map((l) => deriveLinkSecret(KEY, l));
    expect(new Set(secrets).size).toBe(LINKS.length);
    expect(deriveLinkSecret("b".repeat(64), ARCTIC!)).not.toBe(secrets[0]!);
  });

  test("an empty box key is refused", () => {
    expect(() => deriveLinkSecret(" ", ARCTIC!)).toThrow("box key is empty");
  });
});

describe("a link whose receiver has a key format", () => {
  const [, , , SERVICE, ACTIVITY] = LINKS;

  test("the prefix is what the receiver reads, and the HKDF is still over the link id alone", () => {
    const raw = Buffer.from(hkdfSync("sha256", KEY, "foxden/links/v1", "fennec->corsac", 32)).toString("base64url");
    expect(deriveLinkSecret(KEY, SERVICE!)).toBe(`csk_${raw}`);
    // What Corsac's env schema takes for FENNEC_SERVICE_KEY.
    expect(deriveLinkSecret(KEY, SERVICE!)).toMatch(/^csk_[A-Za-z0-9_-]{32,}$/);
    expect(deriveLinkSecret(KEY, ACTIVITY!)).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
  });

  test("Fennec and Corsac together: the key, the origin it calls, and the activity webhook, with nothing pasted", () => {
    const { ops, reports } = planLinks(KEY, [product("fennec"), product("corsac")]);
    const key = deriveLinkSecret(KEY, SERVICE!);
    const secret = deriveLinkSecret(KEY, ACTIVITY!);
    expect(ops.get("fennec")).toEqual(expect.arrayContaining([
      { key: "CORSAC_API_KEY", value: key },
      { key: "CORSAC_ORIGIN", value: "https://corsac.example.com" },
      { key: "CORSAC_ACTIVITY_WEBHOOK_SECRET", value: secret },
    ]));
    expect(ops.get("corsac")).toEqual(expect.arrayContaining([
      { key: "FENNEC_SERVICE_KEY", value: key },
      { key: "FENNEC_ACTIVITY_WEBHOOK_SECRET", value: secret },
      { key: "FENNEC_ACTIVITY_WEBHOOK_URL", value: "https://fennec.example.com/api/webhooks/corsac/activity" },
    ]));
    expect(reports.find((r) => r.id === "fennec->corsac")!.state).toBe("written");
  });

  test("a hand-set CORSAC_API_KEY is left alone and Corsac is given nothing; --force replaces both ends", () => {
    const held = { CORSAC_API_KEY: "csk_set-by-hand", CORSAC_ORIGIN: "https://sign.held.example.com" };
    const kept = planLinks(KEY, [product("fennec", held), product("corsac")]);
    const written = (id: string) => (kept.ops.get(id) ?? []).map((op) => op.key);
    expect(kept.reports.find((r) => r.id === "fennec->corsac")!.state).toBe("operator");
    expect(written("fennec")).not.toContain("CORSAC_API_KEY");
    expect(written("corsac")).not.toContain("FENNEC_SERVICE_KEY");
    const bothSet = planLinks(KEY, [product("fennec", held), product("corsac", { FENNEC_SERVICE_KEY: "csk_other" })]);
    expect(bothSet.reports.find((r) => r.id === "fennec->corsac")!.state).toBe("mismatch");

    const forced = planLinks(KEY, [product("fennec", held), product("corsac")], { force: true });
    const key = deriveLinkSecret(KEY, SERVICE!);
    expect(forced.ops.get("fennec")).toContainEqual({ key: "CORSAC_API_KEY", value: key });
    expect(forced.ops.get("corsac")).toContainEqual({ key: "FENNEC_SERVICE_KEY", value: key });
  });

  test("a re-run on a wired pair writes nothing", () => {
    const first = planLinks(KEY, [product("fennec"), product("corsac")]);
    const env = (id: string) => Object.fromEntries((first.ops.get(id) ?? []).map((op) => [op.key, op.value]));
    const again = planLinks(KEY, [product("fennec", env("fennec")), product("corsac", env("corsac"))]);
    expect(again.ops.size).toBe(0);
    expect(again.reports.filter((r) => (r.to === "corsac" || r.from === "corsac") && r.to !== "library" && r.from !== "library").map((r) => r.state)).toEqual(["wired", "wired", "wired"]);
  });
});

describe("the links name keys both products really read", () => {
  test("every key is in its product's manifest, and ids are registry ids", () => {
    for (const link of LINKS) {
      for (const [id, key] of Object.entries(link.keys)) {
        const m = loadManifest(id);
        expect([...m.env.map((r) => r.key), ...m.unmanaged]).toContain(key);
      }
      if (link.url) expect(loadManifest(link.from).unmanaged).toContain(link.url.key);
    }
  });
});

describe("planLinks", () => {
  test("blank ends are filled with the same secret, and the sender gets the receiver's URL", () => {
    const { ops, reports } = planLinks(KEY, [product("recall"), product("fennec")]);
    const secret = deriveLinkSecret(KEY, ARCTIC!);
    expect(ops.get("recall")).toEqual([
      { key: "CRM_WEBHOOK_SECRET", value: secret },
      { key: "CRM_WEBHOOK_URL", value: "https://fennec.example.com/api/webhooks/arctic" },
    ]);
    expect(ops.get("fennec")).toEqual([{ key: "ARCTIC_WEBHOOK_SECRET", value: secret }]);
    expect(reports.find((r) => r.id === "arctic->fennec")!.state).toBe("written");
    expect(reports.find((r) => r.id === "corsac->fennec")!.state).toBe("unpaired");
  });

  test("a second run writes nothing: both ends already hold the derived value", () => {
    const secret = deriveLinkSecret(KEY, CAPE!);
    const { ops, reports } = planLinks(KEY, [product("cape", { CAPE_FENNEC_SECRET: secret, FENNEC_ORIGIN: "https://crm.example.com" }), product("fennec", { CAPE_FENNEC_SECRET: secret })]);
    expect(ops.size).toBe(0);
    expect(reports.find((r) => r.id === "cape->fennec")!.state).toBe("wired");
  });

  test("matching secrets are not wired while the sender has no address for the receiver; an apex is one", () => {
    const secret = deriveLinkSecret(KEY, CAPE!);
    const ends = (cape: Record<string, string>) => [product("cape", { CAPE_FENNEC_SECRET: secret, ...cape }), product("fennec", { CAPE_FENNEC_SECRET: secret })];
    const lost = planLinks(KEY, ends({}));
    expect(lost.ops.size).toBe(0);
    expect(lost.reports.find((r) => r.id === "cape->fennec")!.state).toBe("no-origin");
    expect(planLinks(KEY, ends({ CODEFOX_APEX: "example.com" })).reports.find((r) => r.id === "cape->fennec")!.state).toBe("wired");
  });

  test("a half-wired link (a product added later) is completed, not rewritten", () => {
    const secret = deriveLinkSecret(KEY, CORSAC!);
    const { ops } = planLinks(KEY, [product("corsac"), product("fennec", { CORSAC_WEBHOOK_SECRET: secret })]);
    expect(ops.get("fennec")!.map((o) => o.key)).not.toContain("CORSAC_WEBHOOK_SECRET");
    expect(ops.get("corsac")!.map((o) => o.key)).toEqual(expect.arrayContaining(["CODEFOX_EVENT_SECRET", "CODEFOX_EVENT_URL"]));
  });

  test("a value set by hand is kept, and the other end is not given a secret that would break the pair", () => {
    const hand = "h".repeat(40);
    const agree = planLinks(KEY, [product("recall", { CRM_WEBHOOK_SECRET: hand }), product("fennec", { ARCTIC_WEBHOOK_SECRET: hand })]);
    expect(agree.ops.size).toBe(0);
    expect(agree.reports.find((r) => r.id === "arctic->fennec")!.state).toBe("operator");
    const half = planLinks(KEY, [product("recall", { CRM_WEBHOOK_SECRET: hand }), product("fennec")]);
    expect(half.ops.size).toBe(0);
    expect(half.reports.find((r) => r.id === "arctic->fennec")!.state).toBe("mismatch");
  });

  test("--force replaces a hand-set value on both ends, and an existing URL", () => {
    const hand = "h".repeat(40);
    const { ops } = planLinks(KEY, [product("recall", { CRM_WEBHOOK_SECRET: hand, CRM_WEBHOOK_URL: "https://old.example/x" }), product("fennec", { ARCTIC_WEBHOOK_SECRET: hand })], { force: true });
    expect(ops.get("recall")!.map((o) => o.key)).toEqual(["CRM_WEBHOOK_SECRET", "CRM_WEBHOOK_URL"]);
    expect(ops.get("fennec")!.map((o) => o.key)).toEqual(["ARCTIC_WEBHOOK_SECRET"]);
  });

  test("a sender's URL already set is left alone, and with no receiver origin none is written", () => {
    const set = planLinks(KEY, [product("recall", { CRM_WEBHOOK_URL: "https://mine.example/hook" }), product("fennec")]);
    expect(set.ops.get("recall")!.map((o) => o.key)).toEqual(["CRM_WEBHOOK_SECRET"]);
    const bare = planLinks(KEY, [product("recall"), product("fennec", {}, null)]);
    expect(bare.ops.get("recall")!.map((o) => o.key)).toEqual(["CRM_WEBHOOK_SECRET"]);
  });

  test("a report names keys, never a value", () => {
    const { reports } = planLinks(KEY, [product("recall"), product("fennec")]);
    const text = JSON.stringify(reports);
    for (const l of LINKS) expect(text).not.toContain(deriveLinkSecret(KEY, l));
  });
});

describe("Library and Fennec: fennec->library (H15)", () => {
  const PAIR = LINKS.find((l) => l.id === "fennec->library")!;
  const written = (ops: Map<string, { key: string }[]>) => [...ops.values()].flat().map((op) => op.key);

  test("one secret, under the key each reads, both ends alike; no URL key, as each reads the origin the suite writes", () => {
    const { ops, reports } = planLinks(KEY, [product("fennec"), product("library")]);
    const secret = deriveLinkSecret(KEY, PAIR);
    expect(ops.get("fennec")).toContainEqual({ key: "LIBRARY_FENNEC_SECRET", value: secret });
    expect(ops.get("library")).toContainEqual({ key: "LIBRARY_FENNEC_SECRET", value: secret });
    expect(reports.find((r) => r.id === "fennec->library")).toMatchObject({ state: "written", writes: { fennec: ["LIBRARY_FENNEC_SECRET"], library: ["LIBRARY_FENNEC_SECRET"] } });
  });

  test("a box paired by hand, the same value at both ends, is set by hand and left alone; only --force replaces it", () => {
    const hand = "fleet-box-pair-secret-set-by-hand-0123456789abcdef";
    const held = () => [product("fennec", { LIBRARY_FENNEC_SECRET: hand }), product("library", { LIBRARY_FENNEC_SECRET: hand })];
    const kept = planLinks(KEY, held());
    expect(kept.reports.find((r) => r.id === "fennec->library")).toMatchObject({ state: "operator", writes: {} });
    expect(written(kept.ops)).not.toContain("LIBRARY_FENNEC_SECRET");
    const forced = planLinks(KEY, held(), { force: true });
    const secret = deriveLinkSecret(KEY, PAIR);
    expect(forced.ops.get("fennec")).toContainEqual({ key: "LIBRARY_FENNEC_SECRET", value: secret });
    expect(forced.ops.get("library")).toContainEqual({ key: "LIBRARY_FENNEC_SECRET", value: secret });
  });

  test("a value set by hand at one end only is two ends that differ, and neither is given one", () => {
    const half = planLinks(KEY, [product("fennec", { LIBRARY_FENNEC_SECRET: "fennec-only-pair-secret-0123456789abcdef" }), product("library")]);
    expect(half.reports.find((r) => r.id === "fennec->library")!.state).toBe("mismatch");
    expect(written(half.ops)).not.toContain("LIBRARY_FENNEC_SECRET");
  });
});

describe("Library and Corsac: corsac->library (SIGN-61)", () => {
  test("one secret, under the key each reads, both ends alike; no URL key, as each reads the origin the suite writes", () => {
    const { ops, reports } = planLinks(KEY, [product("corsac"), product("library")]);
    const secret = deriveLinkSecret(KEY, LINKS.find((l) => l.id === "corsac->library")!);
    expect(ops.get("corsac")).toContainEqual({ key: "LIBRARY_CORSAC_SECRET", value: secret });
    expect(ops.get("library")).toContainEqual({ key: "LIBRARY_CORSAC_SECRET", value: secret });
    expect(reports.find((r) => r.id === "corsac->library")).toMatchObject({ state: "written", writes: { corsac: ["LIBRARY_CORSAC_SECRET"], library: ["LIBRARY_CORSAC_SECRET"] } });
  });
});

describe("ensureBoxKey", () => {
  test("makes a 256-bit key once, owner-only, and reads it back after", async () => {
    const { ctx, writes } = fakeCtx();
    const first = await ensureBoxKey(ctx);
    expect(first.created).toBe(true);
    expect(first.key).toMatch(/^[0-9a-f]{64}$/);
    expect(writes).toEqual([{ path: BOX_KEY_PATH, content: `${first.key}\n`, mode: 0o600 }]);
    const again = await ensureBoxKey(ctx);
    expect(again).toEqual({ key: first.key, created: false });
    expect(writes).toHaveLength(1);
  });
});

describe("init wires the links between the products it installs", () => {
  const ANSWERS = { ...BASE_ANSWERS, domain: "example.com", adminEmail: "ops@example.com" };
  const inputs: ProductPlanInput[] = [planInput("fennec"), planInput("corsac")];
  const multi = buildMultiPlan(inputs, ANSWERS, { box: { vcpu: 8, ramGb: 16, freeDiskGb: 200 } });

  async function seed(id: string, files: Record<string, string>, plan = multi): Promise<Record<string, string>> {
    const manifest = loadManifest(id);
    files[`${manifest.installDir}/${path.basename(manifest.envExample)}`] ??= readFileSync(path.join(REPO, manifest.envExample), "utf8");
    const step = plan.products.find((p) => p.id === id)!.plan.steps.find((s) => s.id === `${id}:env-seed`)!;
    await step.execute(fakeCtx(files).ctx);
    return Object.fromEntries(readEnvValues(files[`${manifest.installDir}/.env`]!));
  }

  test("both halves hold one secret, written once, and a re-run changes nothing", async () => {
    const files: Record<string, string> = {};
    const fennec = await seed("fennec", files);
    const corsac = await seed("corsac", files);
    expect(fennec.CORSAC_WEBHOOK_SECRET).toBeTruthy();
    expect(corsac.CODEFOX_EVENT_SECRET).toBe(fennec.CORSAC_WEBHOOK_SECRET!);
    const host = (loadManifest("fennec").ingress as { subdomain: string }).subdomain;
    expect(corsac.CODEFOX_EVENT_URL).toBe(`https://${host}.example.com/api/webhooks/corsac`);
    expect(fennec.CORSAC_API_KEY).toMatch(/^csk_/);
    expect(corsac.FENNEC_SERVICE_KEY).toBe(fennec.CORSAC_API_KEY!);
    const sign = (loadManifest("corsac").ingress as { subdomain: string }).subdomain;
    expect(fennec.CORSAC_ORIGIN).toBe(`https://${sign}.example.com`);
    expect(fennec.CORSAC_ACTIVITY_WEBHOOK_SECRET).toMatch(/^whsec_/);
    expect(corsac.FENNEC_ACTIVITY_WEBHOOK_SECRET).toBe(fennec.CORSAC_ACTIVITY_WEBHOOK_SECRET!);
    expect(corsac.FENNEC_ACTIVITY_WEBHOOK_URL).toBe(`https://${host}.example.com/api/webhooks/corsac/activity`);
    expect(files[BOX_KEY_PATH]).toMatch(/^[0-9a-f]{64}\n$/);
    const boxKey = files[BOX_KEY_PATH]!;
    const before = { ...files };
    await seed("fennec", files);
    await seed("corsac", files);
    expect(files).toEqual(before);
    expect(files[BOX_KEY_PATH]).toBe(boxKey);
  });

  test("a value the operator already set in Fennec is kept, and Corsac is not given a secret that would not match", async () => {
    const hand = "operator-set-secret-0123456789abcdef0123456789";
    const files: Record<string, string> = { [`${loadManifest("fennec").installDir}/.env`]: `CORSAC_WEBHOOK_SECRET=${hand}\n` };
    // A re-run: Fennec's .env exists, so the plan carries its values and the step keeps them.
    const rerun = buildMultiPlan(
      [planInput("fennec", { envExists: true, envValues: { CORSAC_WEBHOOK_SECRET: hand } }), planInput("corsac")],
      ANSWERS,
      { box: { vcpu: 8, ramGb: 16, freeDiskGb: 200 } },
    );
    const fennec = await seed("fennec", files, rerun);
    const corsac = await seed("corsac", files, rerun);
    expect(fennec.CORSAC_WEBHOOK_SECRET).toBe(hand);
    expect(corsac.CODEFOX_EVENT_SECRET ?? "").toBe("");
  });

  // Fennec alone is the exception: its website webhook end is written (init-pairing.test.ts).
  test("a single product is planned with no link and makes no box key", async () => {
    const solo = buildMultiPlan([planInput("corsac")], ANSWERS, { box: { vcpu: 8, ramGb: 16, freeDiskGb: 200 } });
    const files: Record<string, string> = {};
    const manifest = loadManifest("corsac");
    files[`${manifest.installDir}/${path.basename(manifest.envExample)}`] = readFileSync(path.join(REPO, manifest.envExample), "utf8");
    const step = solo.products[0]!.plan.steps.find((s) => s.id === "corsac:env-seed")!;
    expect(step.preview.join("\n")).not.toContain("box key");
    await step.execute(fakeCtx(files).ctx);
    expect(files[BOX_KEY_PATH]).toBeUndefined();
  });
});

describe("Library's key for Corsac: library->corsac", () => {
  const LINK = LINKS.find((l) => l.id === "library->corsac")!;

  test("Library is given a key for Corsac's Vulpes Library agent and Corsac's origin; Corsac the same key", () => {
    const { ops, reports } = planLinks(KEY, [product("library"), product("corsac")]);
    const key = deriveLinkSecret(KEY, LINK);
    expect(key).toMatch(/^csk_[A-Za-z0-9_-]{32,}$/);
    expect(ops.get("library")).toEqual(expect.arrayContaining([
      { key: "CORSAC_API_KEY", value: key },
      { key: "CORSAC_ORIGIN", value: "https://corsac.example.com" },
    ]));
    expect(ops.get("corsac")).toContainEqual({ key: "LIBRARY_SERVICE_KEY", value: key });
    expect(reports.find((r) => r.id === "library->corsac")!.state).toBe("written");
  });

  test("a key pasted into Library by hand is kept, and Corsac is given nothing", () => {
    const kept = planLinks(KEY, [product("library", { CORSAC_API_KEY: "csk_a-persons-key" }), product("corsac")]);
    expect(kept.reports.find((r) => r.id === "library->corsac")!.state).toBe("operator");
    expect((kept.ops.get("corsac") ?? []).map((op) => op.key)).not.toContain("LIBRARY_SERVICE_KEY");
  });

  test("matching keys with no Corsac address in Library are not wired", () => {
    const key = deriveLinkSecret(KEY, LINK);
    const { reports } = planLinks(KEY, [product("library", { CORSAC_API_KEY: key }, null), product("corsac", { LIBRARY_SERVICE_KEY: key }, null)]);
    expect(reports.find((r) => r.id === "library->corsac")!.state).toBe("no-origin");
  });
});

describe("Corsac's webhook to Library: corsac-webhook->library", () => {
  const LINK = LINKS.find((l) => l.id === "corsac-webhook->library")!;

  test("Corsac and Library are given the same whsec_ secret, Corsac's under LIBRARY_WEBHOOK_SECRET", () => {
    const { ops, reports } = planLinks(KEY, [product("library"), product("corsac")]);
    const secret = deriveLinkSecret(KEY, LINK);
    expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{32,}$/);
    expect(ops.get("library")).toContainEqual({ key: "CORSAC_WEBHOOK_SECRET", value: secret });
    expect(ops.get("corsac")).toContainEqual({ key: "LIBRARY_WEBHOOK_SECRET", value: secret });
    expect(reports.find((r) => r.id === "corsac-webhook->library")!.state).toBe("written");
  });

  test("a secret pasted into Library by hand (a webhook registered in Corsac by hand) is kept", () => {
    const kept = planLinks(KEY, [product("library", { CORSAC_WEBHOOK_SECRET: "whsec_registered-by-hand-0123456789" }), product("corsac")]);
    expect(kept.reports.find((r) => r.id === "corsac-webhook->library")!.state).toBe("operator");
    expect((kept.ops.get("corsac") ?? []).map((op) => op.key)).not.toContain("LIBRARY_WEBHOOK_SECRET");
  });
});
