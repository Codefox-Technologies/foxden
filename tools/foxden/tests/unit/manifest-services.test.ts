/**
 * The sovereignty matrix (PRD v2 §3, R11 + R13): schema validation of the
 * `services:` block, and the drift rule tying operator-supplied envKeys back
 * to the manifest's env contract.
 */
import { describe, expect, test } from "bun:test";
import { loadManifest, MANIFEST_IDS } from "../../src/manifest/load.ts";
import { manifestSchema } from "../../src/manifest/schema.ts";
import { KNOWN_SERVICE_CHECKS } from "../../src/commands/doctor/checks.ts";

const validBase = {
  id: "recall",
  name: "Arctic",
  installDir: "/opt/recall",
  productPath: "products/arctic",
  envExample: "products/arctic/.env.prod.example",
  stack: {
    name: "codefox-recall",
    nameSource: "manifest",
    composeFiles: ["docker-compose.yml"],
    profiles: [],
    overlays: [],
  },
  sizing: { tiers: [{ id: "baseline", vcpu: 2, ramGb: 4, diskGb: 40 }], headroomGb: 1 },
  ports: [80, 443],
  ingress: { mode: "self" },
  health: { url: "http://127.0.0.1:3000/api/health", versionField: "version" },
  images: { registryEnv: "RECALL_REGISTRY", default: "ghcr.io/x", repos: ["a"] },
  backup: { script: "deploy/backup.sh", cron: "35 1 * * *" },
  restore: { script: "deploy/restore.sh" },
  env: [{ key: "ANTHROPIC_API_KEY", kind: "prompted", prompt: "K", answerKey: "k" }],
  unmanaged: ["LUSHA_API_KEY"],
};

/** Does the base manifest, with these services (and any other fields replaced), pass the schema? */
const parses = (services: unknown[], over: Record<string, unknown> = {}): boolean =>
  manifestSchema.safeParse({ ...structuredClone(validBase), ...over, services }).success;

describe("services[] schema", () => {
  test("accepts a well-formed services block with all three sovereignty modes", () => {
    const services = [
      {
        id: "ai",
        label: "AI",
        wizardStep: 6,
        doctorChecks: [],
        sovereignty: {
          codefoxOperated: { available: true, when: "shared tenancy" },
          operatorSupplied: { available: true, envKeys: ["ANTHROPIC_API_KEY"] },
          none: { available: true, degrade: "no write-up" },
        },
        dataLeavesBox: {
          codefoxOperated: "codefox",
          operatorSupplied: "your key",
          none: "nothing",
        },
      },
    ];
    expect(parses(services)).toBe(true);
  });

  /** One service, `id`, with these sovereignty modes. */
  const svc = (id: string, sovereignty: Record<string, unknown>) => ({ id, label: "S", doctorChecks: [], sovereignty, dataLeavesBox: {} });
  const none = { none: { available: true, degrade: "d" } };

  test.each([
    ["requires at least one sovereignty mode", [svc("x", {})]],
    ["rejects a non-kebab id", [svc("Bad_Id", none)]],
    [
      "rejects an operatorSupplied envKey that does not appear in env or unmanaged",
      [svc("ai", { operatorSupplied: { available: true, envKeys: ["NOT_DECLARED"] } })],
    ],
    ["rejects duplicate service ids", [svc("sso", none), svc("sso", none)]],
  ])("%s", (_why, services) => {
    expect(parses(services)).toBe(false);
  });

  test("accepts alternatives and a keyed codefox mode, and holds both to the contract", () => {
    const unmanaged = ["LUSHA_API_KEY", "AUTH_GOOGLE_ID", "AUTH_OIDC_ID", "CODEFOX_AUTH_ISSUER"];
    const sso = (sovereignty: Record<string, unknown>) => parses([svc("sso", sovereignty)], { unmanaged });
    expect(
      sso({
        codefoxOperated: { available: true, when: "Admin", envKeys: ["CODEFOX_AUTH_ISSUER"] },
        operatorSupplied: { available: true, envKeys: ["AUTH_GOOGLE_ID"], alternatives: [["AUTH_OIDC_ID"]] },
      }),
    ).toBe(true);
    expect(sso({ operatorSupplied: { available: true, envKeys: ["AUTH_GOOGLE_ID"], alternatives: [["NOT_DECLARED"]] } })).toBe(false);
    expect(sso({ codefoxOperated: { available: true, when: "Admin", envKeys: ["NOT_DECLARED"] } })).toBe(false);
  });
});

describe("every manifest's services declare only known doctor checks", () => {
  test.each(MANIFEST_IDS.map((id) => [id] as const))("%s", (id) => {
    const manifest = loadManifest(id);
    for (const svc of manifest.services ?? []) {
      for (const check of svc.doctorChecks) {
        expect(KNOWN_SERVICE_CHECKS.has(check)).toBe(true);
      }
    }
  });
});

describe("R11 — recall's bot-identity + sovereignty coverage", () => {
  test("recall carries botIdentity with a 14-day wall", () => {
    const m = loadManifest("recall");
    expect(m.botIdentity).toEqual({
      sessionAgeCheckPath: "/opt/recall/data/bot-service/last-auth",
      maxAgeDays: 14,
    });
  });

  test("bot-identity's 'none' mode is a guest join — Teams always joins signed out, Meet and Zoom where the host admits guests", () => {
    const m = loadManifest("recall");
    const svc = (m.services ?? []).find((s) => s.id === "bot-identity");
    expect(svc?.sovereignty.none?.degrade).toMatch(/guest/);
    expect(svc?.doctorChecks).toContain("bot-session-age");
  });
});

describe("R13 — fennec's enrichment service", () => {
  test("fennec declares enrichment with the Lusha key and a graceful-degrade none mode", () => {
    const m = loadManifest("fennec");
    const svc = (m.services ?? []).find((s) => s.id === "enrichment");
    expect(svc).toBeDefined();
    expect(svc?.sovereignty.operatorSupplied?.envKeys).toContain("LUSHA_API_KEY");
    expect(svc?.sovereignty.none?.degrade).toMatch(/hidden/);
    expect(svc?.doctorChecks).toContain("enrichment-provider");
  });
});

describe("every product carries the services block it promises", () => {
  test.each([
    ["recall", ["sso", "ai", "bot-identity"]],
    ["fennec", ["sso", "ai", "email", "enrichment"]],
    ["pampas", ["sso", "email"]],
    ["management", ["sso", "ai"]],
  ])("%s declares %p", (id, wanted) => {
    const ids = (loadManifest(id).services ?? []).map((s) => s.id);
    expect(ids).toEqual(expect.arrayContaining(wanted));
  });
  test("management's front door is Google, Microsoft Entra or the email link — each complete on its own", () => {
    const sso = (loadManifest("management").services ?? []).find((s) => s.id === "sso")!;
    const supplied = sso.sovereignty.operatorSupplied!;
    expect(supplied.envKeys).toEqual(["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]);
    expect(supplied.alternatives).toContainEqual(["ENTRA_CLIENT_ID", "ENTRA_CLIENT_SECRET"]);
    expect(supplied.alternatives).toContainEqual(["RESEND_API_KEY", "RESEND_FROM_EMAIL"]);
  });
  test("Admin and Arctic ask for their OAuth clients, every one optional — neither forces Google", () => {
    const oauth = /GOOGLE|ENTRA|MICROSOFT/;
    for (const id of ["management", "recall"]) {
      const rows = loadManifest(id).env.filter((r) => oauth.test(r.key));
      expect(rows.length).toBe(5);
      expect(rows.every((r) => r.kind === "prompted" && r.optional === true && r.answerKey !== undefined)).toBe(true);
    }
  });
});
