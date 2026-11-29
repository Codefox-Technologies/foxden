/**
 * `foxden domain` — onboarding ticket 4: from the free hosted address to your own domain, the whole box at once.
 * What moves (every domain-derived key, the pairing origins that named the old address, the ingress, Arctic's tick),
 * what does not (a key the operator pointed elsewhere), the DNS check before anything changes, and the one confirm.
 */
import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { currentBase, domainOps, handoffFor, installedOn, run, type Installed } from "../../src/commands/domain.ts";
import { readEnvValues } from "../../src/env/parse.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import type { CommandRunner, RunResult } from "../../src/ports/runner.ts";
import { boxRun, installedFrom, machine } from "../support/surface-box.ts";
import { FakeFs } from "../support/fake-runner.ts";
import { redirectUris } from "../../src/commands/init/handover.ts";
// recreateAll stands apart from the line above so a sibling change to that line merges cleanly.
import { recreateAll } from "../../src/commands/domain.ts";
import { oldAddresses, signInClients } from "../../src/commands/domain.ts";
import { pairingFor, productHost, suiteOps } from "../../src/commands/init/plan.ts";
import { planLinks } from "../../src/links.ts";
import { planInput } from "../support/plan-inputs.ts";

const OLD = "foxden-suite-k7qa.hosted.codefox.ai";
const IP = "203.0.113.7";
const OK: RunResult = { code: 0, stdout: "", stderr: "" };

function env(lines: Record<string, string>): string {
  return `${Object.entries(lines).map(([k, v]) => `${k}=${v}`).join("\n")}\n`;
}

/** Fennec, Corsac and Admin on the free address, paired — what `init` leaves on a rented box. */
function box(over: { corsacIssuer?: string } = {}): FakeFs {
  const fs = new FakeFs();
  fs.seed(
    "/opt/codefox-crm/.env",
    env({ APP_ORIGIN: `https://crm.${OLD}`, MCP_ALLOWED_HOSTS: `crm.${OLD}`, CODEFOX_AUTH_ISSUER: `https://admin.${OLD}`, CODEFOX_AUTH_ORIGIN: `https://admin.${OLD}`, APP_SECRET: "keep" }),
    0o600,
  );
  fs.seed(
    "/opt/corsac/.env",
    env({ BASE_URL: `https://sign.${OLD}`, CODEFOX_AUTH_ISSUER: over.corsacIssuer ?? `https://admin.${OLD}`, CODEFOX_AUTH_ORIGIN: `https://admin.${OLD}` }),
    0o600,
  );
  fs.seed("/opt/codefox-auth/.env", env({ APP_ORIGIN: `https://admin.${OLD}`, FENNEC_ORIGIN: `https://crm.${OLD}`, CORSAC_ORIGIN: `https://sign.${OLD}` }), 0o600);
  fs.seed("/opt/foxden/ingress/Caddyfile", `{\n\temail ops@example.com\n}\n\ncrm.${OLD} {\n\treverse_proxy 127.0.0.1:3000\n}\n`);
  return fs;
}

const installed = (fs: FakeFs): Promise<Installed[]> =>
  installedFrom(fs, [["fennec", "/opt/codefox-crm"], ["corsac", "/opt/corsac"], ["management", "/opt/codefox-auth"]]);

const resolvesAll = (ip: string) => async () => [ip];

const domain = (args: string[], deps: Parameters<typeof run>[1]) => boxRun(run, args, deps);

describe("what moves", () => {
  test("the base a product is on is read back from its public origin", async () => {
    const products = await installed(box());
    expect(products.map(currentBase)).toEqual([OLD, OLD, OLD]);
  });

  test("every domain-derived key and every pairing origin that named the old address — and nothing else", async () => {
    const ops = domainOps(await installed(box()), "example.com");
    expect(ops.get("fennec")).toEqual([
      { key: "APP_ORIGIN", value: "https://crm.example.com" },
      { key: "MCP_ALLOWED_HOSTS", value: "crm.example.com" },
      { key: "CODEFOX_AUTH_ISSUER", value: "https://admin.example.com" },
      { key: "CODEFOX_AUTH_ORIGIN", value: "https://admin.example.com" },
    ]);
    expect(ops.get("management")).toEqual([
      { key: "APP_ORIGIN", value: "https://admin.example.com" },
      { key: "FENNEC_ORIGIN", value: "https://crm.example.com" },
      { key: "CORSAC_ORIGIN", value: "https://sign.example.com" },
    ]);
    // Corsac's own sender address and secrets are not domain keys: untouched.
    expect(ops.get("corsac")!.map((o) => o.key).sort()).toEqual(["BASE_URL", "CODEFOX_AUTH_ISSUER", "CODEFOX_AUTH_ORIGIN"]);
  });

  test("a pairing the operator pointed at another Admin is theirs, and stays", async () => {
    const ops = domainOps(await installed(box({ corsacIssuer: "https://admin.elsewhere.example" })), "example.com");
    expect(ops.get("corsac")!.map((o) => o.key)).toEqual(["BASE_URL", "CODEFOX_AUTH_ORIGIN"]);
  });

  test("already there: nothing to write", async () => {
    const products = await installed(box());
    expect(domainOps(products, OLD).size).toBe(0);
  });

  test("the redirect URIs only the operator can change, filled in with the new domain", async () => {
    const handoff = handoffFor(await installed(box()), "example.com");
    expect(handoff.some((h) => h.note.includes("https://crm.example.com/api/integrations/google/callback"))).toBe(true);
    expect(handoff.every((h) => !h.note.includes("<new-domain>"))).toBe(true);
  });

  test("with Admin on the box, the move re-registers the sign-in clients, so no row asks for it; without, it does", async () => {
    const products = await installed(box());
    const adminRows = (list: readonly Installed[]) => handoffFor(list, "example.com").filter((h) => h.name === "Codefox Admin sign-in client");
    const withAdmin = products.some((p) => p.manifest.id === "management");
    expect(withAdmin).toBe(true);
    expect(adminRows(products)).toHaveLength(0);
    const elsewhere = adminRows(products.filter((p) => p.manifest.id !== "management"));
    expect(elsewhere.length).toBeGreaterThan(0);
  });
});

describe("reading the box", () => {
  test("every product's .env is checked and read at once — over SSH each is a round trip — in manifest order", async () => {
    const fs = box();
    let inFlight = 0;
    let most = 0;
    const slow = <T>(work: () => Promise<T>) => async (): Promise<T> => {
      most = Math.max(most, ++inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return work();
    };
    const exists = fs.exists.bind(fs);
    const readFile = fs.readFile.bind(fs);
    fs.exists = (path: string) => slow(() => exists(path))();
    fs.readFile = (path: string) => slow(() => readFile(path))();
    const got = await installedOn(fs);
    expect(most).toBeGreaterThan(1);
    expect(got.map((p) => p.manifest.id)).toEqual(["fennec", "management", "corsac"]);
  });

  test("a product in a legacy install dir is installed, and its manifest is rooted where it really is", async () => {
    const fs = box();
    fs.seed("/opt/codefox-recall/.env", env({ APP_URL: `https://meet.${OLD}` }), 0o600);
    const arctic = (await installedOn(fs)).find((p) => p.manifest.id === "recall");
    expect(arctic?.manifest.installDir).toBe("/opt/codefox-recall");
  });
});

describe("foxden domain", () => {
  test("bare: each product's address, and the way to your own when it is the free one", async () => {
    const got = await domain(["--json"], { fs: box(), runner: machine().runner });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ domain: OLD, hosted: true });
    expect((got.doc!.products as unknown[]).length).toBe(3);
    const prose = await domain([], { fs: box(), runner: machine().runner });
    expect(prose.out).toContain(`https://crm.${OLD}`);
    expect(prose.out).toContain("foxden domain set <yours>");
  });

  test("--json also says what to register at Google and Microsoft: the hand-over's list, as full addresses for this box", async () => {
    const got = await domain(["--json"], { fs: box(), runner: machine().runner });
    const rows = Object.fromEntries((got.doc!.products as Array<{ id: string; redirects: { google: string[]; microsoft: string[] } }>).map((p) => [p.id, p.redirects]));
    // Admin is on the box and carries the sign-in, so a product's own door (Corsac's Google callback) is not listed.
    expect(rows).toEqual({
      fennec: { google: [`https://crm.${OLD}/api/integrations/google/callback`], microsoft: [`https://crm.${OLD}/api/integrations/microsoft/callback`] },
      corsac: { google: [], microsoft: [] },
      management: {
        google: [`https://admin.${OLD}/api/auth/google/callback`, `https://admin.${OLD}/api/directory/google/callback`],
        microsoft: [`https://admin.${OLD}/api/auth/entra/callback`, `https://admin.${OLD}/api/directory/entra/callback`],
      },
    });
    // The same function the hand-over prints from, so the two cannot list different addresses.
    expect(redirectUris("corsac", "https://sign.example.com/", false)).toEqual({
      google: ["https://sign.example.com/api/auth/google/callback"],
      microsoft: ["https://sign.example.com/api/auth/microsoft/callback"],
    });
    expect(redirectUris("pampas", "https://forms.example.com", false).microsoft).toEqual(["https://forms.example.com/api/auth/microsoft/callback"]);
    expect(redirectUris("recall", "https://meet.example.com", true)).toEqual({ google: ["https://meet.example.com/api/calendar/callback"], microsoft: ["https://meet.example.com/api/calendar/callback"] });
    expect(redirectUris("communications", "https://agent.example.com", true)).toEqual({ google: [], microsoft: [] });
    // Without Admin on the box, a product's own door is what to register.
    const alone = new FakeFs();
    alone.seed("/opt/corsac/.env", env({ BASE_URL: "https://sign.example.com" }), 0o600);
    const solo = await domain(["--json"], { fs: alone, runner: machine().runner });
    expect((solo.doc!.products as Array<{ redirects: unknown }>)[0]!.redirects).toEqual({
      google: ["https://sign.example.com/api/auth/google/callback"],
      microsoft: ["https://sign.example.com/api/auth/microsoft/callback"],
    });
  });

  test("nothing installed: exit 3, and what to run first", async () => {
    const got = await domain(["--json"], { fs: new FakeFs(), runner: machine().runner });
    expect(got.code).toBe(3);
    expect(got.doc?.error).toContain("foxden init");
  });

  test("a host that does not reach the box yet: the records to make, exit 1, nothing written or run", async () => {
    const fs = box();
    const m = machine();
    const got = await domain(["set", "example.com", "--host", `deploy@${IP}`, "--yes"], { fs, runner: m.runner, resolve: async (name) => (name.startsWith("crm.") ? [IP] : null) });
    expect(got.code).toBe(1);
    expect(got.err).toContain("2 hosts do not point at this box yet");
    expect(got.err).toMatch(/A\s+\*\.example\.com\s+203\.0\.113\.7/);
    expect(got.err).toContain("--skip-dns-check");
    expect(m.calls).toHaveLength(0);
    expect(fs.atomicWrites).toHaveLength(0);
  });

  test("off a terminal without --yes: refused at 2 with the plan, nothing changed", async () => {
    const fs = box();
    const got = await domain(["set", "example.com", "--json"], { fs, runner: machine().runner, resolve: resolvesAll(IP) });
    expect(got.code).toBe(2);
    expect(got.doc).toMatchObject({ ok: false, needsConfirmation: true });
    expect(fs.atomicWrites).toHaveLength(0);
  });

  test("--dry-run: the plan, the DNS it lacks, and nothing touched", async () => {
    const fs = box();
    const m = machine();
    const got = await domain(["set", "example.com", "--dry-run", "--json"], { fs, runner: m.runner, resolve: async () => null });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ dryRun: true, plan: { domain: "example.com", dnsMissing: ["crm.example.com", "admin.example.com", "sign.example.com"] } });
    expect(m.calls).toHaveLength(0);
  });

  test("--yes: every .env moved, the ingress rewritten with its contact kept, caddy restarted, each product recreated", async () => {
    const fs = box();
    const m = machine();
    const got = await domain(["set", "Example.com", "--host", `deploy@${IP}`, "--yes", "--json"], { fs, runner: m.runner, resolve: resolvesAll(IP) });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ changed: true, plan: { domain: "example.com", ip: IP } });
    const crm = readEnvValues(await fs.readFile("/opt/codefox-crm/.env"));
    expect(crm.get("APP_ORIGIN")).toBe("https://crm.example.com");
    expect(crm.get("CODEFOX_AUTH_ISSUER")).toBe("https://admin.example.com");
    expect(crm.get("APP_SECRET")).toBe("keep");
    expect(fs.modeOf("/opt/codefox-crm/.env")).toBe(0o600);
    const caddy = await fs.readFile("/opt/foxden/ingress/Caddyfile");
    expect(caddy).toContain("email ops@example.com");
    expect(caddy).toContain("crm.example.com {");
    expect(caddy).toContain("sign.example.com {");
    // No product is served at an old host any more: what is left of one is a redirect (see "the old addresses").
    expect(caddy).not.toMatch(/hosted\.codefox\.ai \{\n\t(?!redir )/);
    expect(m.calls.some((c) => c.includes("restart") && c.includes("caddy"))).toBe(true);
    // One `up -d` for the ingress, one per product.
    expect(m.calls.filter((c) => c.at(-2) === "up" && c.at(-1) === "-d")).toHaveLength(4);
    expect((got.doc!.handoff as unknown[]).length).toBeGreaterThan(0);
  });

  test("an address that is not a domain is refused before anything is looked up", async () => {
    let asked = 0;
    const got = await domain(["set", "https://example.com", "--yes", "--json"], { fs: box(), runner: machine().runner, resolve: async () => (asked++, [IP]) });
    expect(got.code).toBe(2);
    expect(got.doc?.error).toContain("not a URL");
    expect(asked).toBe(0);
  });

  test("a domain move preserves internal certificates without requiring an ACME contact", async () => {
    const fs = box();
    fs.seed("/opt/foxden/ingress/Caddyfile", `# foxden-tls: internal\n{\n\tlocal_certs\n}\ncrm.${OLD} {\n\treverse_proxy 127.0.0.1:3010\n}\n`);
    const got = await domain(["set", "den.example.com", "--yes", "--json"], { fs, runner: machine().runner, resolve: resolvesAll(IP) });
    expect(got.code).toBe(0);
    const caddy = await fs.readFile("/opt/foxden/ingress/Caddyfile");
    expect(caddy).toContain("local_certs");
    expect(caddy).toContain("crm.den.example.com");
    expect(caddy).not.toContain("email");
  });
});

describe("recreating the products", () => {
  test("all at once, each its own compose project — and every failure said, while the rest still come back", async () => {
    let inFlight = 0;
    let most = 0;
    const started: string[] = [];
    const runner: CommandRunner = {
      async run(argv) {
        started.push(argv.join(" "));
        most = Math.max(most, ++inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        return argv.some((a) => a.includes("/opt/corsac")) ? { code: 1, stdout: "", stderr: "port is already allocated" } : OK;
      },
    };
    const products = ["fennec", "management", "corsac"].map((id) => loadManifest(id));
    const err = await recreateAll(runner, box(), products).catch((e: Error) => e);
    expect(most).toBe(3);
    expect(started).toHaveLength(3);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("docker could not recreate Corsac");
    expect((err as Error).message).toContain("port is already allocated");
    expect(await recreateAll(runner, box(), products.slice(0, 2))).toBeUndefined();
  });
});

describe("recorded shared Arctic domain", () => {
  const dir = loadManifest("recall").installDir;
  const caddyPath = "/opt/foxden/ingress/Caddyfile";
  function sharedBox(session = false, membershipUrl = `https://admin.${OLD}/people`) {
    const fs = box();
    fs.seed(`${dir}/.env`, env({
      APP_URL: `https://meet.${OLD}`, ARCTIC_DOMAIN: `meet.${OLD}`,
      FOXDEN_INGRESS: "shared", COMPOSE_PROFILES: "updater", AUTH_SECRET: "kept-session-secret",
      CODEFOX_AUTH_ISSUER: `https://admin.${OLD}`, CODEFOX_AUTH_ORIGIN: `https://admin.${OLD}`,
      MEMBERSHIP_ADMIN_URL: membershipUrl,
      ARCTIC_BASIC_AUTH_GATE: session ? "off" : "on", ARCTIC_BASIC_AUTH_USER: "operator",
      ARCTIC_BASIC_AUTH_HASH: "$$2a$$14$$" + "a".repeat(53),
    }), 0o600);
    fs.seed("/opt/codefox-auth/.env", env({ APP_ORIGIN: `https://admin.${OLD}`, RECALL_ORIGIN: `https://meet.${OLD}` }), 0o600);
    fs.seed(`${dir}/.foxden-calendar-sync.conf`, 'url = "http://127.0.0.1:3000/api/cron/calendar-sync"\n', 0o600);
    return fs;
  }

  test.each([false, true])("domain change keeps Arctic's edge policy (session=%s)", async (session) => {
    const fs = sharedBox(session);
    const { runner } = machine();
    const got = await domain(["set", "new.example.com", "--yes", "--json"], { fs, runner, resolve: resolvesAll(IP) });
    expect(got.code).toBe(0);
    const arctic = readEnvValues(await fs.readFile(`${dir}/.env`));
    expect(arctic.get("APP_URL")).toBe("https://meet.new.example.com");
    expect(arctic.get("CODEFOX_AUTH_ISSUER")).toBe("https://admin.new.example.com");
    expect(arctic.get("MEMBERSHIP_ADMIN_URL")).toBe("https://admin.new.example.com/people");
    expect(arctic.get("COMPOSE_PROFILES")).toBe("updater");
    const admin = readEnvValues(await fs.readFile("/opt/codefox-auth/.env"));
    expect(admin.get("RECALL_ORIGIN")).toBe("https://meet.new.example.com");
    const caddy = await fs.readFile(caddyPath);
    expect(caddy).toContain("meet.new.example.com {");
    expect(caddy).toContain("handle_path /bot-connect/*");
    expect(caddy).toContain(session ? "forward_auth 127.0.0.1:3000" : "basic_auth");
    expect(caddy).not.toContain("8787");
    expect(fs.modeOf(caddyPath)).toBe(0o600);
    expect(await fs.readFile(`${dir}/.foxden-calendar-sync.conf`)).toContain("http://127.0.0.1:3000/");
    expect(JSON.stringify(got.doc!.handoff)).toContain("RECALL_ORIGIN at https://meet.new.example.com");
  });

  test("a tick an older init pointed at the public address is repointed to loopback, not carried to the new domain", async () => {
    const fs = sharedBox(false);
    fs.seed(`${dir}/.foxden-calendar-sync.conf`, `url = "https://meet.${OLD}/api/cron/calendar-sync"\nheader = "X-Cron-Secret: s"\n`, 0o600);
    const got = await domain(["set", "new.example.com", "--yes", "--json"], { fs, runner: machine().runner, resolve: resolvesAll(IP) });
    expect(got.code).toBe(0);
    expect(await fs.readFile(`${dir}/.foxden-calendar-sync.conf`)).toBe(
      'url = "http://127.0.0.1:3000/api/cron/calendar-sync"\nheader = "X-Cron-Secret: s"\n',
    );
  });

  test("domain change preserves an independently configured directory", async () => {
    const fs = sharedBox(false, "https://directory.enterprise.example/team");
    const got = await domain(["set", "new.example.com", "--yes", "--json"], {
      fs, runner: machine().runner, resolve: resolvesAll(IP),
    });
    expect(got.code).toBe(0);
    expect(readEnvValues(await fs.readFile(`${dir}/.env`)).get("MEMBERSHIP_ADMIN_URL"))
      .toBe("https://directory.enterprise.example/team");
  });

  test("rejected proxy candidate leaves all active files unchanged", async () => {
    const fs = sharedBox();
    const before = await fs.readFile(`${dir}/.env`);
    const beforeCaddy = await fs.readFile(caddyPath);
    const calls: string[][] = [];
    const runner: CommandRunner = { async run(argv, options) {
      calls.push(argv);
      expect(options?.stdin).toContain("meet.new.example.com");
      return { code: 1, stdout: "", stderr: "synthetic rejection" };
    } };
    const got = await domain(["set", "new.example.com", "--yes", "--json"], { fs, runner, resolve: resolvesAll(IP) });
    expect(got.code).toBe(1);
    expect(got.doc?.changed).toBe(false);
    expect(await fs.readFile(`${dir}/.env`)).toBe(before);
    expect(await fs.readFile(caddyPath)).toBe(beforeCaddy);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("validate");
  });

  test("unknown installation layout refuses before any commands run", async () => {
    const fs = sharedBox();
    fs.seed(`${dir}/.env`, "FOXDEN_INGRESS=typo\n");
    const m = machine();
    const got = await domain(["set", "new.example.com", "--yes", "--json"], { fs, runner: m.runner });
    expect(got.code).toBe(3);
    expect(got.doc?.error).toContain("unknown FOXDEN_INGRESS");
    expect(m.calls).toHaveLength(0);
  });
});

/**
 * What the real move broke (a rented server moved from one domain to another from Admin's console):
 * the products kept each other's old addresses, nobody could sign in afterwards, and the old addresses went dark.
 * The box below is what `init` leaves: every address in it comes out of init's own functions, so a link or a peer
 * origin init starts writing tomorrow is in this test tomorrow.
 */
const FROM = "203-0-113-7.sslip.io";
const TO = "203.0.113.7.nip.io";
const SUITE = ["fennec", "corsac", "pampas", "management"] as const;
const SCRIPT = "apps/auth/scripts/provision-oauth-client.mjs";

/** What an operator set by hand, per product: none of it is an address of a product on this box. */
const BY_HAND: Record<string, Record<string, string>> = {
  corsac: { EMAIL_FROM: `Acme <hello@${FROM}>`, ALLOWED_EMAIL_DOMAINS: FROM },
  fennec: { PULSE_ORIGIN: `https://pulse.${FROM}`, PARTNER_HOOK_URL: `https://hooks.${FROM}/crm` },
};

function suiteBox(base: string): FakeFs {
  const manifests = SUITE.map((id) => loadManifest(id));
  const origin = (id: string): string => `https://${productHost(loadManifest(id), base)}`;
  const peers = Object.fromEntries(manifests.map((m) => [m.id, { installDir: m.installDir, origin: origin(m.id) }]));
  const pairing = pairingFor(manifests.map((m) => planInput(m)), base);
  const envs: Record<string, Record<string, string>> = {};
  for (const m of manifests) {
    const own: Record<string, string> = {};
    for (const row of m.env) {
      if (row.kind === "derived" && row.from === "domain") own[row.key] = row.shape === "https-url" ? origin(m.id) : productHost(m, base);
    }
    Object.assign(own, pairing[m.id]);
    for (const op of suiteOps(m.id, own, peers)) own[op.key] = op.value;
    envs[m.id] = own;
  }
  const links = planLinks("a-box-key-for-this-test", manifests.map((m) => ({ id: m.id, env: envs[m.id]!, origin: origin(m.id) })));
  for (const [id, ops] of links.ops) for (const op of ops) envs[id]![op.key] = op.value;
  const fs = new FakeFs();
  for (const m of manifests) fs.seed(`${m.installDir}/.env`, env({ ...envs[m.id]!, ...BY_HAND[m.id] }), 0o600);
  fs.seed("/opt/foxden/ingress/Caddyfile", `{\n\temail owner@example.com\n}\n\ncrm.${base} {\n\treverse_proxy 127.0.0.1:3010\n}\n`);
  return fs;
}

const envOf = async (fs: FakeFs, id: string) => readEnvValues(await fs.readFile(`${loadManifest(id).installDir}/.env`));
const move = (fs: FakeFs, runner: CommandRunner, to = TO, flags: string[] = []) =>
  domain(["set", to, "--yes", "--json", ...flags], { fs, runner, resolve: resolvesAll(IP) });
const registrations = (calls: string[][]) => calls.filter((c) => c.includes(SCRIPT));

describe("a suite moved from one domain to another", () => {
  test("the box under test is the one that broke: products name each other, and the links carry URLs", async () => {
    const fs = suiteBox(FROM);
    expect((await envOf(fs, "fennec")).get("CORSAC_ORIGIN")).toBe(`https://sign.${FROM}`);
    const corsac = await envOf(fs, "corsac");
    expect(corsac.get("FENNEC_ORIGIN")).toBe(`https://crm.${FROM}`);
    expect(corsac.get("CODEFOX_EVENT_URL")).toBe(`https://crm.${FROM}/api/webhooks/corsac`);
    expect(corsac.get("FENNEC_ACTIVITY_WEBHOOK_URL")).toBe(`https://crm.${FROM}/api/webhooks/corsac/activity`);
    expect((await envOf(fs, "management")).get("PAMPAS_ORIGIN")).toBe(`https://forms.${FROM}`);
  });

  test("no .env line still names the old domain, except what the operator set by hand", async () => {
    const fs = suiteBox(FROM);
    const before = Object.fromEntries(await Promise.all(SUITE.map(async (id) => [id, await envOf(fs, id)] as const)));
    expect((await move(fs, machine().runner)).code).toBe(0);
    for (const id of SUITE) {
      const after = await envOf(fs, id);
      const stale = [...after].filter(([, value]) => value.includes(FROM)).map(([key]) => key);
      expect({ id, stale: stale.sort() }).toEqual({ id, stale: Object.keys(BY_HAND[id] ?? {}).sort() });
      for (const [key, was] of before[id]!) {
        // Every address moved host for host, with its path kept; everything else (secrets, switches) is untouched.
        const expected = key in (BY_HAND[id] ?? {}) ? was : was.replaceAll(FROM, TO);
        expect({ id, key, value: after.get(key) }).toEqual({ id, key, value: expected });
      }
    }
  });

  test("a URL on a host that is not a product of this box is the operator's, whatever domain it is on", async () => {
    const ops = domainOps(await installedOn(suiteBox(FROM)), TO);
    const keys = (id: string) => ops.get(id)!.map((o) => o.key);
    expect(keys("fennec")).not.toContain("PULSE_ORIGIN");
    expect(keys("fennec")).not.toContain("PARTNER_HOOK_URL");
    expect(keys("corsac")).not.toContain("EMAIL_FROM");
    expect(keys("corsac")).not.toContain("ALLOWED_EMAIL_DOMAINS");
    expect(keys("corsac")).toEqual(expect.arrayContaining(["BASE_URL", "FENNEC_ORIGIN", "CODEFOX_EVENT_URL", "FENNEC_ACTIVITY_WEBHOOK_URL", "CODEFOX_AUTH_ISSUER"]));
  });

  test("a move that stopped half way: the products still to move name the moved ones by their old hosts, and follow", async () => {
    const fs = suiteBox(FROM);
    // Fennec was written before the run died; Corsac was not.
    fs.seed("/opt/codefox-crm/.env", (await fs.readFile("/opt/codefox-crm/.env")).replaceAll(`crm.${FROM}`, `crm.${TO}`), 0o600);
    expect((await move(fs, machine().runner)).code).toBe(0);
    expect((await envOf(fs, "corsac")).get("CODEFOX_EVENT_URL")).toBe(`https://crm.${TO}/api/webhooks/corsac`);
    expect((await envOf(fs, "management")).get("FENNEC_ORIGIN")).toBe(`https://crm.${TO}`);
  });
});

describe("sign-in after a move", () => {
  test("every product that signs in through Admin is named, with the address its own client sends", async () => {
    const installed = await installedOn(suiteBox(FROM));
    expect(signInClients(installed, TO, domainOps(installed, TO))).toEqual([
      { id: "fennec", name: "Fennec", redirectUri: `https://crm.${TO}/api/auth/codefox/callback` },
      { id: "pampas", name: "Pampas", redirectUri: `https://forms.${TO}/api/auth/codefox/callback` },
      { id: "corsac", name: "Corsac", redirectUri: `https://sign.${TO}/api/auth/codefox/callback` },
    ]);
  });

  test("the move ends by giving Admin each return address, in Admin's container, once Admin is back up on its new .env", async () => {
    const fs = suiteBox(FROM);
    const m = machine();
    const got = await move(fs, m.runner);
    expect(got.code).toBe(0);
    const admin = "/opt/codefox-auth";
    expect(registrations(m.calls)).toEqual(
      [["fennec", "crm"], ["pampas", "forms"], ["corsac", "sign"]].map(([id, sub]) => [
        "docker", "compose", "--project-directory", admin, "-f", `${admin}/docker-compose.deploy.yml`,
        "exec", "-T", "app", "node", SCRIPT,
        "--id", id!, "--app", id!, "--redirect-uri", `https://${sub}.${TO}/api/auth/codefox/callback`, "--if-registered",
      ]),
    );
    // After every product is recreated (Admin among them), and after Admin's .env says where the products are now.
    const ups = m.calls.flatMap((c, i) => (c.at(-2) === "up" && c.at(-1) === "-d" ? [i] : []));
    expect(m.calls.findIndex((c) => c.includes(SCRIPT))).toBeGreaterThan(Math.max(...ups));
    expect(m.calls.some((c) => c.includes(admin) && c.at(-2) === "up")).toBe(true);
    expect((await envOf(fs, "management")).get("FENNEC_ORIGIN")).toBe(`https://crm.${TO}`);
    expect(got.doc!.signIn).toEqual([
      { product: "fennec", name: "Fennec", redirectUri: `https://crm.${TO}/api/auth/codefox/callback` },
      { product: "pampas", name: "Pampas", redirectUri: `https://forms.${TO}/api/auth/codefox/callback` },
      { product: "corsac", name: "Corsac", redirectUri: `https://sign.${TO}/api/auth/codefox/callback` },
    ]);
  });

  test("Admin refusing one is said plainly, by product, with what Admin said: exit 1, and the others are still given", async () => {
    const m = machine();
    const runner: CommandRunner = {
      async run(argv, opts) {
        await m.runner.run(argv, opts);
        return argv.includes(SCRIPT) && argv.includes("corsac") ? { code: 1, stdout: "", stderr: "provision-oauth-client: connect ECONNREFUSED db:5432\n" } : OK;
      },
    };
    const got = await move(suiteBox(FROM), runner);
    expect(got.code).toBe(1);
    expect(got.doc).toMatchObject({ ok: false, changed: true });
    expect(got.doc!.error).toContain("Admin did not take the new sign-in address of Corsac (Admin said: provision-oauth-client: connect ECONNREFUSED db:5432)");
    expect(got.doc!.error).toContain("nobody can sign in there until it does");
    expect(got.doc!.error).toContain(`foxden domain set ${TO}`);
    expect(registrations(m.calls).map((c) => c[c.indexOf("--id") + 1])).toEqual(["fennec", "pampas", "corsac"]);
    // The page that started the move still learns where Admin is now.
    expect((got.doc!.plan as { origins: Record<string, string> }).origins.management).toBe(`https://admin.${TO}`);
  });

  test("an Admin build from before this step is named as that, not as a stack trace", async () => {
    const runner: CommandRunner = {
      async run(argv) {
        return argv.includes(SCRIPT) ? { code: 1, stdout: "", stderr: "Error: unknown flag --if-registered\nUsage: node scripts/provision-oauth-client.mjs [options]\n    at parseArgs (file:///repo/apps/auth/scripts/provision-oauth-client.mjs:95:22)\n" } : OK;
      },
    };
    const got = await move(suiteBox(FROM), runner);
    expect(got.code).toBe(1);
    expect(got.doc!.error).toContain("Admin did not take the new sign-in address of Fennec; Pampas; Corsac");
    expect(got.doc!.error).toContain("older build that cannot do this step. Update Admin, then run this again");
    expect(got.doc!.error).not.toContain("at parseArgs");
  });

  test("set to the domain the box is already on: nothing is rewritten, and Admin is given every address again", async () => {
    const fs = suiteBox(FROM);
    const m = machine();
    const got = await move(fs, m.runner, FROM);
    expect(got.code).toBe(0);
    expect(fs.atomicWrites.filter((path) => path.endsWith("/.env"))).toHaveLength(0);
    expect(registrations(m.calls).map((c) => c[c.indexOf("--redirect-uri") + 1])).toEqual([
      `https://crm.${FROM}/api/auth/codefox/callback`,
      `https://forms.${FROM}/api/auth/codefox/callback`,
      `https://sign.${FROM}/api/auth/codefox/callback`,
    ]);
  });

  test("a product paired with an Admin somewhere else is not this box's to register; with no Admin here, nothing is", async () => {
    const elsewhere = box({ corsacIssuer: "https://admin.elsewhere.example" });
    const m = machine();
    expect((await move(elsewhere, m.runner, "example.com")).code).toBe(0);
    expect(registrations(m.calls).map((c) => c[c.indexOf("--id") + 1])).toEqual(["fennec"]);

    const alone = new FakeFs();
    alone.seed("/opt/corsac/.env", env({ BASE_URL: `https://sign.${OLD}`, CODEFOX_AUTH_ISSUER: `https://admin.${OLD}` }), 0o600);
    const solo = machine();
    const got = await move(alone, solo.runner, "example.com");
    expect(got.code).toBe(0);
    expect(registrations(solo.calls)).toHaveLength(0);
    expect(got.doc!.signIn).toEqual([]);
  });

  test("on a terminal the move says what it did about sign-in and the old addresses, and a failure names the step", async () => {
    const said = await domain(["set", TO, "--yes"], { fs: suiteBox(FROM), runner: machine().runner, resolve: resolvesAll(IP) });
    expect(said.code).toBe(0);
    expect(said.out + said.err).toContain("Sign-in: Admin sends people back to Fennec, Pampas, Corsac at these addresses, and no longer to any other.");
    expect(said.out + said.err).toContain("4 old addresses redirect here for as long as their DNS points at this box (--no-redirect stops that).");
    const runner: CommandRunner = { run: async (argv) => (argv.includes(SCRIPT) ? { code: 1, stdout: "", stderr: "provision-oauth-client: no\n" } : OK) };
    const failed = await domain(["set", TO, "--yes"], { fs: suiteBox(FROM), runner, resolve: resolvesAll(IP) });
    expect(failed.code).toBe(1);
    expect(failed.out + failed.err).toContain("give Admin each product's new sign-in address");
    expect(failed.err).toContain("foxden domain: Admin did not take the new sign-in address of Fennec (Admin said: provision-oauth-client: no)");
  });

  test("a dry run and a refusal register nothing", async () => {
    const m = machine();
    await domain(["set", TO, "--dry-run", "--json"], { fs: suiteBox(FROM), runner: m.runner, resolve: resolvesAll(IP) });
    await domain(["set", TO, "--json"], { fs: suiteBox(FROM), runner: m.runner, resolve: resolvesAll(IP) });
    expect(m.calls).toHaveLength(0);
  });
});

describe("the old addresses", () => {
  const redirect = (from: string, to: string) => `# foxden-redirect: ${from} -> ${to}\n${from} {\n\tredir https://${to}{uri} 307\n}`;
  // Manifest order, which is the order the ingress is written in.
  const SUBS = ["crm", "admin", "forms", "sign"];

  test("each one answers with a redirect to the same path on the new one, Admin's included, and the document says so", async () => {
    const fs = suiteBox(FROM);
    const got = await move(fs, machine().runner);
    const caddy = await fs.readFile("/opt/foxden/ingress/Caddyfile");
    for (const sub of SUBS) {
      expect(caddy).toContain(`${sub}.${TO} {\n`);
      expect(caddy).toContain(redirect(`${sub}.${FROM}`, `${sub}.${TO}`));
    }
    expect(got.doc!.redirects).toEqual(SUBS.map((sub) => ({ from: `${sub}.${FROM}`, to: `${sub}.${TO}` })));
  });

  test("the document names each product's new address by product id, before and after the move", async () => {
    const origins = { fennec: `https://crm.${TO}`, management: `https://admin.${TO}`, corsac: `https://sign.${TO}`, pampas: `https://forms.${TO}` };
    const dry = await domain(["set", TO, "--dry-run", "--json"], { fs: suiteBox(FROM), runner: machine().runner, resolve: resolvesAll(IP) });
    expect((dry.doc!.plan as { origins: unknown }).origins).toEqual(origins);
    const done = await move(suiteBox(FROM), machine().runner);
    expect((done.doc!.plan as { origins: unknown }).origins).toEqual(origins);
  });

  test("--no-redirect leaves them out, and drops the ones an earlier move kept", async () => {
    const fs = suiteBox(FROM);
    const got = await move(fs, machine().runner, TO, ["--no-redirect"]);
    expect(await fs.readFile("/opt/foxden/ingress/Caddyfile")).not.toContain(FROM);
    expect(got.doc!.redirects).toEqual([]);

    const kept = suiteBox(FROM);
    await move(kept, machine().runner);
    expect(await kept.readFile("/opt/foxden/ingress/Caddyfile")).toContain(FROM);
    await move(kept, machine().runner, TO, ["--no-redirect"]);
    expect(await kept.readFile("/opt/foxden/ingress/Caddyfile")).not.toContain(FROM);
  });

  test("a second move points the first move's old addresses at where the products are now, not at the address in between", async () => {
    const fs = suiteBox(FROM);
    await move(fs, machine().runner);
    const got = await move(fs, machine().runner, "example.org");
    expect(got.doc!.redirects).toEqual(expect.arrayContaining([
      { from: `crm.${FROM}`, to: "crm.example.org" },
      { from: `crm.${TO}`, to: "crm.example.org" },
      { from: `admin.${FROM}`, to: "admin.example.org" },
      { from: `admin.${TO}`, to: "admin.example.org" },
    ]));
    expect((got.doc!.redirects as unknown[]).length).toBe(8);
  });

  test("moving back: an address a product is served at again is a site, never a redirect to itself", async () => {
    const fs = suiteBox(FROM);
    await move(fs, machine().runner);
    const got = await move(fs, machine().runner, FROM);
    const caddy = await fs.readFile("/opt/foxden/ingress/Caddyfile");
    expect(caddy).toContain(`crm.${FROM} {\n\timport foxden_not_answering\n\thandle`);
    expect(caddy).not.toContain(`# foxden-redirect: crm.${FROM} `);
    expect(got.doc!.redirects).toEqual(SUBS.map((sub) => ({ from: `${sub}.${TO}`, to: `${sub}.${FROM}` })));
  });

  test("the kept ones are read from their marker lines, and one that is not two hostnames is ignored", async () => {
    const installed = await installedOn(suiteBox(TO));
    const caddyfile = `${redirect(`crm.${FROM}`, `crm.${TO}`)}\n# foxden-redirect: bad/host -> crm.${TO}\n`;
    const got = oldAddresses(caddyfile, installed, "example.org");
    expect(got).toEqual(expect.arrayContaining([
      { from: `crm.${FROM}`, to: "crm.example.org" },
      { from: `crm.${TO}`, to: "crm.example.org" },
    ]));
    expect(got.some((r) => r.from.includes("/"))).toBe(false);
  });
});
