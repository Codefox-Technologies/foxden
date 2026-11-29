import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { ARCTIC_MACHINE_PATHS, arcticGate, ingressCaddyfile, savedRedirects, savedTlsMode, resolveTlsMode } from "../../src/commands/init/ingress.ts";
import { buildIngressSteps, INGRESS_DIR } from "../../src/commands/init/plan.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { fakeCtx } from "../support/exec-ctx.ts";
import { ANSWERS } from "../support/seed-ops.ts";
import { stackFile } from "../../src/stack/files.ts";

const HASH = "$2a$04$" + "a".repeat(53);
const basic = { kind: "basic" as const, user: "arctic", hash: HASH };
const values = (entries: Record<string, string | undefined>) => new Map(Object.entries(entries).filter((entry): entry is [string, string] => entry[1] !== undefined));
const auth = { ARCTIC_BASIC_AUTH_USER: "arctic", ARCTIC_BASIC_AUTH_HASH: HASH.replaceAll("$", "$$") };
const answers = { ...ANSWERS, domain: "new.example.com", adminEmail: "ops@example.com" };
const fennec = loadManifest("fennec");
const admin = loadManifest("management");

describe("private-network certificate policy", () => {
  const sites = [{ host: "admin.den.example.com", upstreamPort: 3020 }];
  test("internal mode requests local certificates and survives a domain change", () => {
    const config = ingressCaddyfile(sites, "", "internal");
    expect(config).toContain("local_certs");
    expect(config).not.toContain("email");
    expect(resolveTlsMode(undefined, config)).toBe("internal");
    expect(ingressCaddyfile([{ ...sites[0]!, host: "admin.other.example.com" }], "", savedTlsMode(config))).toContain("local_certs");
  });
  test("public stays the default and existing CA policy cannot silently change", () => {
    const config = ingressCaddyfile(sites, "owner@example.com");
    expect(resolveTlsMode(undefined, config)).toBe("public");
    expect(resolveTlsMode("internal", null)).toBe("internal");
    expect(() => resolveTlsMode("internal", config)).toThrow("migration");
    expect(() => resolveTlsMode("public", ingressCaddyfile(sites, "", "internal"))).toThrow("migration");
    expect(() => resolveTlsMode("typo", null)).toThrow("must be");
    expect(() => savedTlsMode("# foxden-tls: typo\n")).toThrow("unknown");
    expect(() => savedTlsMode("{ local_certs }\n")).toThrow("custom internal");
  });
});

describe("Arctic gate policy for a shared proxy", () => {
  test.each([undefined, "", "on", "OFF", "typo"])("%s keeps Basic Auth", (gate) => {
    expect(arcticGate(values({ ...auth, ...(gate === undefined ? {} : { ARCTIC_BASIC_AUTH_GATE: gate }) }))).toEqual(basic);
  });
  test("only literal off with configured app sign-in selects the session gate", () => {
    for (const provider of [
      { CODEFOX_AUTH_ISSUER: "https://admin.example.com" },
      { AUTH_GOOGLE_ID: "id", AUTH_GOOGLE_SECRET: "secret" },
      { AUTH_OIDC_ID: "id", AUTH_OIDC_SECRET: "secret", AUTH_OIDC_ISSUER: "https://tenant.example.com" },
    ]) expect(arcticGate(values({ ARCTIC_BASIC_AUTH_GATE: "off", AUTH_SECRET: "s".repeat(32), ...provider }))).toEqual({ kind: "session" });
  });
  test("removing Basic Auth without complete sign-in fails closed", () => {
    for (const config of [{}, { AUTH_SECRET: "s" }, { CODEFOX_AUTH_ISSUER: "https://admin.example.com" }, { AUTH_SECRET: "s", AUTH_GOOGLE_ID: "id" }]) {
      expect(() => arcticGate(values({ ARCTIC_BASIC_AUTH_GATE: "off", ...config }))).toThrow("sign-in is not configured");
    }
  });
  test("malformed or injected credentials are rejected without echoing their values", () => {
    for (const config of [
      {}, { ...auth, ARCTIC_BASIC_AUTH_USER: "user\nrespond secret" },
      { ...auth, ARCTIC_BASIC_AUTH_HASH: "not-a-hash" }, { ...auth, ARCTIC_BASIC_AUTH_HASH: HASH + "\n}" },
    ]) expect(() => arcticGate(values(config))).toThrow("valid Basic Auth");
  });
});

describe("Arctic routes", () => {
  test("the app and console upstreams match the shipped loopback bindings", () => {
    const compose = stackFile("recall", "docker-compose.yml");
    expect(compose).toContain('"127.0.0.1:3000:3000"');
    expect(compose).toContain('"127.0.0.1:6080:6080"');
  });

  test("Basic Auth exempts only the exact HMAC endpoints without gating other suite sites", () => {
    const text = ingressCaddyfile([
      { host: "admin.example.com", upstreamPort: 3020 },
      { host: "meet.example.com", upstreamPort: 3000, arctic: basic },
    ], "ops@example.com");
    expect(text.indexOf("basic_auth")).toBeGreaterThan(text.indexOf("meet.example.com"));
    expect(text).toContain(`arctic ${HASH}`);
    expect(text).toContain("not path /api/admin/mirror /api/admin/members /api/admin/activity /api/mcp /api/suite/read\n");
    expect(text).toContain("basic_auth @human {");
    expect(text).toContain("handle_path /bot-connect/*");
    expect(text).toContain("127.0.0.1:6080");
    expect(text).not.toContain("8787");
    expect(text).toContain("forward_auth 127.0.0.1:3000");
    expect(text).toContain("uri /api/connect/authz");
  });
  test("every path the gate lets through is an Arctic route that checks its own credential", () => {
    const app = new URL("../../../../products/arctic/app", import.meta.url).pathname;
    for (const path of ARCTIC_MACHINE_PATHS) {
      const route = readFileSync(`${app}${path}/route.ts`, "utf8");
      expect([path, /adminFeed|validateSuiteToken|serveSuiteRead/.test(route)]).toEqual([path, true]);
    }
  });
  test("session mode probes the app as plain HTTP before upgrading the console WebSocket", () => {
    const text = ingressCaddyfile([{ host: "meet.example.com", upstreamPort: 3000, arctic: { kind: "session" } }], "ops@example.com");
    expect(text).toContain("uri /api/connect/authz");
    expect(text).toContain("header_up -Connection");
    expect(text).toContain("header_up -Upgrade");
    expect(text.indexOf("forward_auth")).toBeLessThan(text.indexOf("reverse_proxy 127.0.0.1:6080"));
    expect(text).not.toContain("basic_auth");
    expect(text).not.toContain("encode");
    expect(text).not.toContain("response_buffers");
    expect(text).toContain("max_size 25MB");
  });
  test("unsafe addresses, duplicate hosts, extra Arctic routes and invalid ports never render", () => {
    for (const host of ["meet.example.com { respond 200 }", "x.example.com\n}", "*.example.com", "x.example.com:80"]) {
      expect(() => ingressCaddyfile([{ host, upstreamPort: 3000 }], "ops@example.com")).toThrow();
    }
    expect(() => ingressCaddyfile([{ host: "meet.example.com", upstreamPort: 0 }], "ops@example.com")).toThrow();
    expect(() => ingressCaddyfile([{ host: "meet.example.com", upstreamPort: 3000 }, { host: "MEET.example.com", upstreamPort: 3020 }], "ops@example.com")).toThrow("two products");
    expect(() => ingressCaddyfile([{ host: "meet.example.com", upstreamPort: 8787, arctic: basic }], "ops@example.com")).toThrow();
    expect(() => ingressCaddyfile([{ host: "meet.example.com", upstreamPort: 3000, arctic: basic, routes: [{ pathPrefix: "/api", upstreamPort: 8787 }] }], "ops@example.com")).toThrow();
    expect(() => ingressCaddyfile([{ host: "meet.example.com", upstreamPort: 3000, routes: [{ pathPrefix: "/x\n}", upstreamPort: 3020 }] }], "ops@example.com")).toThrow();
    expect(() => ingressCaddyfile([], "ops@example.com\nadmin off")).toThrow();
  });
});

describe("old addresses after a domain move", () => {
  const sites = [{ host: "crm.new.example.com", upstreamPort: 3010 }];
  const old = { from: "crm.old.example.com", to: "crm.new.example.com" };

  test("each is its own site that sends the same path to the new host, with a redirect a browser does not keep", () => {
    const config = ingressCaddyfile(sites, "ops@example.com", "public", [old]);
    expect(config).toContain("crm.new.example.com {\n\timport foxden_not_answering\n\treverse_proxy 127.0.0.1:3010\n}");
    expect(config).toContain("# foxden-redirect: crm.old.example.com -> crm.new.example.com\ncrm.old.example.com {\n\tredir https://crm.new.example.com{uri} 307\n}\n");
    expect(savedRedirects(config)).toEqual([old]);
    expect(savedRedirects(null)).toEqual([]);
    expect(savedRedirects(ingressCaddyfile(sites, "ops@example.com"))).toEqual([]);
  });

  test("a host a product is served at is never also a redirect, and a redirect is written once", () => {
    const config = ingressCaddyfile(sites, "ops@example.com", "public", [
      { from: "CRM.new.example.com", to: "crm.elsewhere.example.com" },
      old,
      { ...old, to: "crm.third.example.com" },
      { from: "same.example.com", to: "same.example.com" },
    ]);
    expect(savedRedirects(config)).toEqual([old]);
    expect(config.match(/^crm\.new\.example\.com \{$/gm)).toHaveLength(1);
  });

  test("a redirect cannot carry configuration: an address that is not a bare hostname never renders, and a marker that is not one is not read back", () => {
    expect(() => ingressCaddyfile(sites, "ops@example.com", "public", [{ from: "old.example.com {\n\trespond 200\n}", to: "crm.new.example.com" }])).toThrow("bare DNS hostname");
    expect(() => ingressCaddyfile(sites, "ops@example.com", "public", [{ from: "old.example.com", to: "evil.example.com/path" }])).toThrow("bare DNS hostname");
    expect(savedRedirects("# foxden-redirect: old.example.com -> evil.example.com/{uri}\n# foxden-redirect: a.example.com -> b.example.com\n")).toEqual([
      { from: "a.example.com", to: "b.example.com" },
    ]);
  });
});

describe("an app that is not answering", () => {
  const sites = [
    { host: "admin.example.com", upstreamPort: 3020 },
    { host: "crm.example.com", upstreamPort: 3010, routes: [{ pathPrefix: "/mcp", upstreamPort: 3011 }] },
    { host: "meet.example.com", upstreamPort: 3000, arctic: basic },
  ];
  const old = { from: "admin.old.example.com", to: "admin.example.com" };

  test("every product site shows the plain page in place of Caddy's empty 502, and the file still reads back", () => {
    for (const tls of ["public", "internal"] as const) {
      const config = ingressCaddyfile(sites, "ops@example.com", tls, [old]);
      expect(config.match(/^\(foxden_not_answering\) \{$/gm)).toHaveLength(1);
      expect(config).toContain("\thandle_errors 502 503 504 {\n\t\theader Content-Type \"text/html; charset=utf-8\"\n\t\theader Cache-Control \"no-store\"\n\t\trespond <<HTML\n");
      expect(config).toContain("\t\t\tHTML 503\n");
      expect(config).toContain("This app is not answering right now");
      expect(config).not.toContain("—");
      for (const site of sites) expect(config).toContain(`${site.host} {\n\timport foxden_not_answering\n`);
      // A redirect never reaches an app, so it has no need of the page.
      expect(config.match(/\timport foxden_not_answering$/gm)).toHaveLength(sites.length);
      expect(savedTlsMode(config)).toBe(tls);
      expect(savedRedirects(config)).toEqual([old]);
    }
  });
});

describe("ingress activation", () => {
  test("installed domains survive adding a product under a different base", async () => {
    const { ctx, files, mutations } = fakeCtx({
      [`${fennec.installDir}/.env`]: "APP_ORIGIN=https://crm.original.example.com\n",
      [`${admin.installDir}/.env`]: "APP_ORIGIN=https://identity.example.com\n",
    });
    await buildIngressSteps([fennec, admin], answers)[0]!.execute(ctx);
    expect(files[`${INGRESS_DIR}/Caddyfile`]).toContain("crm.original.example.com {");
    expect(files[`${INGRESS_DIR}/Caddyfile`]).toContain("identity.example.com {");
    expect(files[`${INGRESS_DIR}/Caddyfile`]).not.toContain("new.example.com");
    expect(mutations[0]!.argv).toContain("validate");
    expect(mutations[0]!.argv).toContain("none");
  });
  test("the old addresses a domain move left redirecting survive adding a product", async () => {
    const moved = ingressCaddyfile([{ host: "crm.original.example.com", upstreamPort: 3010 }], "ops@example.com", "public", [
      { from: "crm.before.example.com", to: "crm.original.example.com" },
    ]);
    const { ctx, files } = fakeCtx({
      [`${fennec.installDir}/.env`]: "APP_ORIGIN=https://crm.original.example.com\n",
      [`${admin.installDir}/.env`]: "APP_ORIGIN=https://admin.original.example.com\n",
      [`${INGRESS_DIR}/Caddyfile`]: moved,
    });
    await buildIngressSteps([fennec, admin], answers)[0]!.execute(ctx);
    const written = files[`${INGRESS_DIR}/Caddyfile`]!;
    expect(written).toContain("admin.original.example.com {");
    expect(written).toContain("crm.before.example.com {\n\tredir https://crm.original.example.com{uri} 307\n}");
    expect(savedRedirects(written)).toEqual([{ from: "crm.before.example.com", to: "crm.original.example.com" }]);
  });
  test("a rejected candidate leaves both active files untouched", async () => {
    const { ctx, files, writes } = fakeCtx({ [`${INGRESS_DIR}/Caddyfile`]: "old", [`${INGRESS_DIR}/docker-compose.yml`]: "old compose" });
    ctx.mutate = async () => ({ code: 1, stdout: "", stderr: "invalid configuration" });
    await expect(buildIngressSteps([fennec], answers)[0]!.execute(ctx)).rejects.toThrow("current configuration was preserved");
    expect(files[`${INGRESS_DIR}/Caddyfile`]).toBe("old");
    expect(files[`${INGRESS_DIR}/docker-compose.yml`]).toBe("old compose");
    expect(writes).toHaveLength(0);
  });
  test("Arctic's installed gate is loaded at execution and hashes stay out of the preview and argv", async () => {
    const steps = buildIngressSteps([admin], answers, { arctic: { host: "meet.example.com", installDir: "/opt/recall" } });
    const { ctx, files, writes, mutations } = fakeCtx({ "/opt/recall/.env": Object.entries({ ...auth, APP_URL: "https://meet.example.com", COMPOSE_PROFILES: "updater" }).map(([k, v]) => `${k}=${v}`).join("\n") });
    await steps[0]!.execute(ctx);
    expect(files[`${INGRESS_DIR}/Caddyfile`]).toContain(HASH);
    expect(writes.find((w) => w.path.endsWith("/Caddyfile"))?.mode).toBe(0o600);
    expect(steps.flatMap((s) => s.preview).join("\n")).not.toContain(HASH);
    expect(mutations.flatMap((m) => m.argv).join(" ")).not.toContain(HASH);
  });
  test("an unmigrated TLS profile or a mismatched app URL cannot be added", async () => {
    for (const record of [
      "APP_URL=https://meet.example.com\nCOMPOSE_PROFILES=tls,updater\n",
      "APP_URL=https://meet.example.com\nCOMPOSE_PROFILES=*\n",
      "APP_URL=https://another.example.com\nCOMPOSE_PROFILES=updater\n",
    ]) {
      const { ctx, mutations, writes } = fakeCtx({ "/opt/recall/.env": record });
      await expect(buildIngressSteps([admin], answers, { arctic: { host: "meet.example.com", installDir: "/opt/recall" } })[0]!.execute(ctx)).rejects.toThrow("Arctic shared ingress");
      expect(mutations).toHaveLength(0);
      expect(writes).toHaveLength(0);
    }
  });
  test("a missing Arctic configuration or unsafe installed origin fails before mutation", async () => {
    const { ctx, mutations, writes } = fakeCtx();
    await expect(buildIngressSteps([admin], answers, { arctic: { host: "meet.example.com", installDir: "/opt/recall" } })[0]!.execute(ctx)).rejects.toThrow("configuration is required");
    expect(mutations).toHaveLength(0);
    expect(writes).toHaveLength(0);
    for (const origin of ["not-a-url", "http://crm.example.com", "https://user:pass@crm.example.com", "https://crm.example.com/path", "https://crm.example.com:8443"]) {
      const run = fakeCtx({ [`${fennec.installDir}/.env`]: `APP_ORIGIN=${origin}\n` });
      await expect(buildIngressSteps([fennec], answers)[0]!.execute(run.ctx)).rejects.toThrow("HTTPS origin");
      expect(run.mutations).toHaveLength(0);
    }
  });
});
