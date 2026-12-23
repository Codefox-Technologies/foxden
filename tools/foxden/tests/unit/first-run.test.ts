/**
 * A first install as a person meets it: what it asks and when it refuses, and going on with one that stopped. The whole
 * run, in process: the server is a FakeRunner and a FakeFs, the answers are scripted.
 */
import { describe, expect, test } from "bun:test";
import { run } from "../../src/commands/init/apply.ts";
import { domainFrom, nothingFits, starters, tooSmall, type Room } from "../../src/commands/init/ask.ts";
import { NOTHING_INSTALLED } from "../../src/commands/init/capacity.ts";
import { INSTALLABLE_IDS } from "../../src/manifest/load.ts";
import { scriptedAsk } from "../../src/term/ask.ts";
import { stripSgr } from "../support/ansi.ts";
import { captureConsole } from "../support/capture.ts";
import { PIPE_CAPS, TTY_CAPS } from "../support/caps.ts";
import { FakeFs, FakeRunner, type ScriptEntry } from "../support/fake-runner.ts";

const GB = 1024 ** 3;
const SERVER = "203.0.113.7";
const STATE = "/opt/foxden/.foxden-init-state.json";
const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
const no = (stderr: string) => ({ code: 1, stdout: "", stderr });

interface Server {
  ramGb?: number;
  /** A command that fails, once. */
  failsOnce?: (argv: string[]) => boolean;
  /** Docker says it went well and leaves a container it made switched off, once. */
  leavesOneOff?: boolean;
}

/** A new Ubuntu server with 4 processors: no Docker, no crontab, and everything it is told to do works. */
function server({ ramGb = 8, failsOnce, leavesOneOff = false }: Server = {}): FakeRunner {
  let left = failsOnce === undefined ? 0 : 1;
  let off = leavesOneOff ? 1 : 0;
  const says = (match: (a: string[]) => boolean, result = ok()): ScriptEntry => ({ match, result });
  return new FakeRunner([
    says((a) => left > 0 && failsOnce!(a) && left-- > 0, no("connection reset by peer")),
    says((a) => a[0] === "id", ok("0\n")),
    says((a) => a[0] === "which", ok("/usr/bin/apt-get\n")),
    says((a) => a[0] === "uname", ok("x86_64\n")),
    says((a) => a[0] === "nproc", ok("4\n")),
    says((a) => a[0] === "free", ok(`Mem: ${Math.floor(ramGb * 0.94 * GB)} 1 1\n`)),
    says((a) => a[0] === "df", ok(`Avail\n${75 * GB}\n`)),
    says((a) => a[0] === "docker" && (a[1] === "--version" || a[1] === "ps"), no("not found")),
    says((a) => a[0] === "ip", ok(JSON.stringify([{ addr_info: [{ family: "inet", local: SERVER }] }]))),
    says((a) => a[0] === "crontab" && a[1] === "-l", no("no crontab")),
    says((a) => a[0] === "sshd", no("not found")),
    says((a) => a[0] === "curl" && a.at(-1)!.includes("checkip"), ok(`${SERVER}\n`)),
    says((a) => a[0] === "curl", ok("-----BEGIN PGP PUBLIC KEY BLOCK-----\n")),
    says((a) => a[0] === "docker" && a[1] === "exec" && a.includes("foxden-updater"), ok('{"state":"idle"}')),
    says((a) => off > 0 && a.includes("ps") && a.includes("created") && off-- > 0, ok("853b0d0846a5\n")),
    says(() => true),
  ]);
}

function disk(): FakeFs {
  const fs = new FakeFs();
  fs.seed("/etc/os-release", 'ID=ubuntu\nVERSION_ID="24.04"\nVERSION_CODENAME=noble\n', 0o644);
  return fs;
}

const healthy = (async () => ({ ok: true, status: 200, json: async () => ({ ok: true, db: true, version: "abc1234" }) })) as unknown as typeof fetch;

/** One `foxden install`. `answers` null: a script, so nobody is asked. `points`: the domains whose names reach it. */
async function install(args: string[], o: { fs: FakeFs; runner?: FakeRunner; answers?: unknown[] | null; points?: string[]; picked?: boolean; env?: Record<string, string>; codefox?: typeof fetch }) {
  const ask = scriptedAsk([...(o.answers ?? [])]);
  const runner = o.runner ?? server();
  const seen = captureConsole({ eol: true });
  try {
    const code = await run(args, {
      runner,
      fs: o.fs,
      ask,
      env: o.env ?? {},
      hostname: () => "box",
      fetchImpl: healthy,
      hostedFetch: o.codefox ?? ((async () => ({ ok: false })) as never),
      hostedWaits: { pollMs: 0, giveUpMs: 0 },
      sleep: async () => undefined,
      domainExists: async () => true,
      takesMail: async () => true,
      dnsProbe: async (name) => ((o.points ?? []).some((d) => name.endsWith(`.${d}`)) ? [SERVER] : []),
      terminal: { caps: o.answers === null ? PIPE_CAPS : TTY_CAPS, allowMotion: false },
      ...(o.picked ? { picked: true } : {}),
    });
    return { code, said: stripSgr([...seen.out, ...seen.err].join("")), out: stripSgr(seen.out.join("")), asked: ask.asked, runner };
  } finally {
    seen.restore();
  }
}

/** What foxden made for an app and only its `.env` holds. */
const secretsIn = (env: string): string[] => [...env.matchAll(/^([A-Z0-9_]+=[0-9a-f]{32,})$/gm)].map((m) => m[1]!);

/** Whose company an app's `.env` says it is. */
async function filed(fs: FakeFs, app: string): Promise<Record<string, string>> {
  const rows = (await fs.readFile(`/opt/${app}/.env`)).matchAll(/^(ALLOWED_EMAIL_DOMAINS|SIGNIN_ALLOWED_DOMAINS|HOME_ORG_ID|ORG_NAME|SEED_OWNER_EMAIL|BOOTSTRAP_ADMIN_EMAIL)=(\S+)$/gm);
  return Object.fromEntries([...rows].map((row) => [row[1]!, row[2]!]));
}

const kinds = (asked: ReadonlyArray<{ kind: string }>): string[] => asked.map((a) => a.kind);

describe("a first install", () => {
  test("asks which apps, the domain and the email, shows what it will do, and does nothing before the yes", async () => {
    const fs = disk();
    const { code, said, asked } = await install([], { fs, answers: [["fennec", "pampas"], "https://www.Acme.com/about", "ada@acme.com", false] });
    expect(code).toBe(0);
    expect(kinds(asked)).toEqual(["multiselect", "text", "text", "confirm"]);
    for (const url of ["https://crm.acme.com", "https://forms.acme.com", "https://admin.acme.com"]) expect(said).toContain(url);
    expect(said).toContain("Nothing was installed");
    expect(await fs.exists("/opt/codefox-crm/.env")).toBe(false);
    expect(await fs.exists(STATE)).toBe(false);
    // Never offered: Admin, which comes with them; Codefox's own tool; and what this machine switches off.
    for (const id of ["management", "pulse"]) expect(asked[0]!.options).not.toContain(id);
    const off = await install([], { fs, env: { FOXDEN_DISABLED_PRODUCTS: "fennec" }, answers: [Symbol("stopped")] });
    expect(off.asked[0]!.options).not.toContain("fennec");
    expect(off.asked[0]!.options).toContain("pampas");
  });

  test("ends with the link that signs the owner in, and shows no other secret", async () => {
    const fs = disk();
    const { code, out, said, runner } = await install([], { fs, answers: [["fennec"], "acme.com", "ada@acme.com", true], points: ["acme.com"] });
    expect(code).toBe(0);
    const link = out.trim().split("\n").at(-1)!.trim();
    expect(link).toMatch(/^https:\/\/admin\.acme\.com\/\S+[0-9a-f]{32,}$/);
    const env = `${await fs.readFile("/opt/codefox-crm/.env")}\n${await fs.readFile("/opt/codefox-auth/.env")}`;
    const others = secretsIn(env).map((line) => line.split("=")[1]!).filter((value) => !link.includes(value));
    expect(others.length).toBeGreaterThan(5);
    for (const value of others) expect(said).not.toContain(value);
    runner.expectCall(["rm", "-f", STATE]);
  });

  test("an app's settings file holds what is set and nothing else; one that is there is left as it is", async () => {
    const fs = disk();
    await install([], { fs, answers: [["fennec"], "acme.com", "ada@acme.com", true], points: ["acme.com"] });
    const path = "/opt/codefox-crm/.env";
    const text = await fs.readFile(path);
    const [about, values] = [text.split("\n").filter((l) => l.startsWith("#")), text.split("\n").filter((l) => l !== "" && !l.startsWith("#"))];
    expect(about.join("\n")).toContain(`${path}.example`);
    expect(text.indexOf("ALLOWED_EMAIL_DOMAINS=")).toBeLessThan(text.indexOf("Made or worked out by foxden"));
    expect(text.indexOf("APP_SECRET=")).toBeGreaterThan(text.indexOf("Made or worked out by foxden"));
    expect(values.filter((line) => !/^[A-Z][A-Z0-9_]*=\S/.test(line))).toEqual(["COMPOSE_PROFILES="]);
    // What the shipped example sets itself is set here too.
    const shipped = [...(await fs.readFile(`${path}.example`)).matchAll(/^([A-Z][A-Z0-9_]*)=[^\s#]/gm)].map((m) => m[1]!);
    expect(shipped.filter((key) => !values.some((line) => line.startsWith(`${key}=`)))).toEqual([]);

    await fs.writeFile(STATE, "");
    const theirs = `# ours, do not touch\n#: what an older foxden wrote\nMADE_UP=kept\n${text}`;
    await fs.writeFile(path, theirs);
    expect((await install(["--products", "fennec", "--reapply"], { fs, picked: true, answers: [true], points: ["acme.com"] })).code).toBe(0);
    expect(await fs.readFile(path)).toBe(theirs);
  });

  test("somebody without a domain types none, and gets a free address from Codefox where it gives them out", async () => {
    const said: string[] = [];
    const codefox = (async (input: string, init?: RequestInit) => {
      const [method, path] = [init?.method ?? "GET", new URL(input).pathname];
      said.push(`${method} ${path} ${init?.body ?? ""}`);
      const at = { label: "acme-com-k7qa", fqdn: "acme-com-k7qa.hosted.codefox.ai" };
      if (method === "GET") return Response.json({ giving: true });
      if (path.endsWith("/verify")) return Response.json({ ...at, ipv4: SERVER, releaseSecret: "rs_0123456789abcdef0123456789abcdef" });
      return Response.json({ ...at, id: "hn_1", challenge: { path: "/.well-known/foxden-hosted/tok_0123456789abcdefXYZ", body: "body_0123456789abcdefghijklmnopqrstuv" }, expiresAt: "2099-01-01T00:00:00.000Z" }, { status: 201 });
    }) as unknown as typeof fetch;
    const fs = disk();
    const got = await install([], { fs, codefox, env: { FOXDEN_ISSUER: "https://codefox.test" }, answers: [["fennec"], "none", "ada@acme.com", true], points: ["hosted.codefox.ai"] });
    expect(got.code).toBe(0);
    expect(kinds(got.asked)).toEqual(["multiselect", "text", "text", "confirm"]);
    expect(got.said).toContain("https://crm.acme-com-k7qa.hosted.codefox.ai");
    // What Codefox is told: a name made from the email's domain, and the server's address. Never the email.
    expect(said.join("\n")).not.toContain("ada@");
  });

  test("a script is asked nothing, and is told every answer that is missing", async () => {
    const { code, said, asked } = await install(["--products", "fennec,pampas", "--non-interactive"], { fs: disk(), answers: null });
    expect(code).toBe(2);
    expect(asked).toEqual([]);
    expect(said).toContain("--domain");
    expect(said).toContain("--admin-email");
  });
});

test("an app added later: only which one and the yes are asked, Admin and the app know each other, and a stop never offers to move the others", async () => {
  const fs = disk();
  await install([], { fs, answers: [["fennec"], "acme.com", "ada@acme.com", true], points: ["acme.com"] });
  // What the runner's `rm` does on a server.
  await fs.writeFile(STATE, "");
  const added = await install([], { fs, answers: [["corsac"], true], points: ["acme.com"] });
  expect(added.code).toBe(0);
  expect(kinds(added.asked)).toEqual(["multiselect", "confirm"]);
  expect(added.asked[0]!.options).not.toContain("fennec");
  expect(added.said).toContain("Signatures is installed on box");
  expect(added.out.trim().split("\n").at(-1)!.trim()).toBe("https://admin.acme.com/people");
  // Without these two halves nobody can sign in to it.
  const [app, admin] = [await fs.readFile("/opt/corsac/.env"), await fs.readFile("/opt/codefox-auth/.env")];
  expect(app).toContain("\nCODEFOX_AUTH_ISSUER=https://admin.acme.com\n");
  expect(admin).toContain("\nCORSAC_ORIGIN=https://sign.acme.com\n");
  const feed = /^CODEFOX_AUTH_FEED_SECRET=(\S+)$/m.exec(app)![1];
  expect(admin).toContain(`\nFEED_SECRET_CORSAC=${feed}\n`);

  // The first app went on alone, so Admin is new too when the second one comes: the domain is somebody's address already.
  const small = disk();
  await install(["--products", "fennec", "--domain", "acme.com", "--admin-email", "ada@acme.com", "--non-interactive", "--no-ip-lookup"], { fs: small, answers: null, points: ["acme.com"] });
  await small.writeFile(STATE, "");
  const stops = (argv: string[]) => argv.includes("pull") && argv.some((a) => a.includes("/opt/pampas"));
  expect((await install([], { fs: small, runner: server({ failsOnce: stops }), answers: [["pampas"], true], points: ["acme.com"] })).code).toBe(1);
  const again = await install([], { fs: small, answers: [] });
  expect(again.asked).toEqual([]);
  expect(again.said).toContain("Going on with the install that stopped: Forms and Admin at acme.com.");
});

describe("the owner's address", () => {
  test("names the company by its domain; a personal one names none, so then it is the server's", async () => {
    for (const [owner, company] of [["ada@acme.com", "acme.com"], ["ada@gmail.com", "acme-apps.com"]] as const) {
      const fs = disk();
      expect((await install([], { fs, answers: [["pampas", "library"], "acme-apps.com", owner, true], points: ["acme-apps.com"] })).code).toBe(0);
      const org = `org_${company.replace(/\W/g, "_")}`;
      expect(await filed(fs, "codefox-auth")).toEqual({ SIGNIN_ALLOWED_DOMAINS: company, HOME_ORG_ID: org, ORG_NAME: company, BOOTSTRAP_ADMIN_EMAIL: owner });
      expect(await filed(fs, "pampas")).toEqual({ ALLOWED_EMAIL_DOMAINS: company, ORG_NAME: company, SEED_OWNER_EMAIL: owner });
      expect(await filed(fs, "library")).toEqual({ ALLOWED_EMAIL_DOMAINS: company, SEED_OWNER_EMAIL: owner });
    }
  });

  test("a personal one is refused where an app goes on without Admin: it would let in everybody at the provider", async () => {
    const fs = disk();
    const { code, said } = await install(["--products", "fennec", "--domain", "acme.com", "--admin-email", "ada@gmail.com", "--non-interactive", "--no-ip-lookup"], { fs, answers: null, points: ["acme.com"] });
    expect(code).toBe(2);
    expect(said).toContain("anybody can have an address at gmail.com");
    expect(await fs.exists("/opt/codefox-crm/.env")).toBe(false);
  });

  test("an app added later belongs to the same owner and company, whatever was set on the server since", async () => {
    const fs = disk();
    await install([], { fs, answers: [["corsac"], "acme.com", "ada@gmail.com", true], points: ["acme.com"] });
    await fs.writeFile(STATE, "");
    // Moved to another domain, given a mail sender, and Admin's first owner taken out of its file once they were in.
    const since: [RegExp, string][] = [[/\.acme\.com/g, ".acme.io"], [/^CODEFOX_APEX=.*$/m, "CODEFOX_APEX=acme.io"], [/^EMAIL_FROM=.*$/m, "EMAIL_FROM=hello@send.acme.io"], [/^BOOTSTRAP_ADMIN_EMAIL=.*$/m, "BOOTSTRAP_ADMIN_EMAIL="]];
    for (const app of ["corsac", "codefox-auth"]) {
      await fs.writeFile(`/opt/${app}/.env`, since.reduce((env, [was, now]) => env.replace(was, now), await fs.readFile(`/opt/${app}/.env`)));
    }
    expect((await install([], { fs, answers: [["pampas"], true], points: ["acme.io"] })).code).toBe(0);
    expect(await fs.readFile("/opt/pampas/.env")).toContain("\nBASE_URL=https://forms.acme.io\n");
    expect(await filed(fs, "pampas")).toMatchObject({ ALLOWED_EMAIL_DOMAINS: "acme.com", SEED_OWNER_EMAIL: "ada@gmail.com" });
  });
});

describe("a server with little room", () => {
  const room = (ramGb: number, freeDiskGb: number, vcpu = 2): Room => ({ box: { vcpu, ramGb: ramGb * 0.94, freeDiskGb }, installed: NOTHING_INSTALLED, noAdmin: false });

  test("one sold with 4 GB of memory and a 40 GB disk runs two apps and Admin", () => {
    expect(starters(INSTALLABLE_IDS, room(4, 36))).toEqual(["fennec", "pampas"]);
    expect(tooSmall(["fennec", "pampas"], room(4, 36))).toBeNull();
    expect(tooSmall(["fennec", "pampas", "corsac"], room(4, 36))).toBe("Customers, Forms, Signatures and Admin need 5 GB of memory, and this server has 4. Without Customers, Forms or Signatures it fits.");
  });

  test("too many apps named: the list comes back with them ticked; no room for any: it says so before the first question", async () => {
    const many = await install(["--products", "fennec,pampas,corsac"], { fs: disk(), runner: server({ ramGb: 4 }), picked: true, answers: [["fennec"], "acme.com", "ada@acme.com", false] });
    expect(many.said).toContain("Without Customers, Forms or Signatures it fits.");
    expect(kinds(many.asked)).toEqual(["multiselect", "text", "text", "confirm"]);
    const none = await install([], { fs: disk(), runner: server({ ramGb: 2 }), answers: [] });
    expect(none.code).toBe(1);
    expect(none.asked).toEqual([]);
    expect(none.said).toContain("no app fits on this server");
    expect(nothingFits(INSTALLABLE_IDS, room(4, 36))).toBeNull();
  });
});

describe("an install that stopped", () => {
  const PULL = (argv: string[]) => argv.includes("pull") && argv.some((a) => a.includes("/opt/pampas"));

  test("goes on by itself, and the domain can still be put right", async () => {
    // A personal address leaves the company filed under the server's domain, which is put right with it.
    for (const owner of ["ada@acme.com", "ada@gmail.com"]) {
      const fs = disk();
      const first = await install([], { fs, runner: server({ failsOnce: PULL }), answers: [["fennec", "pampas"], "acme.con.com", owner, true] });
      expect(first.code).toBe(1);
      expect(first.said).toContain("foxden install");
      expect(await fs.readFile("/opt/codefox-crm/.env")).toContain("https://crm.acme.con.com");

      const again = await install([], { fs, answers: ["no", "acme.com"], points: ["acme.com"] });
      expect(again.code).toBe(0);
      expect(kinds(again.asked)).toEqual(["select", "text"]);
      for (const app of ["codefox-crm", "pampas", "codefox-auth"]) {
        const env = await fs.readFile(`/opt/${app}/.env`);
        expect(env).toContain(".acme.com");
        expect(env).not.toMatch(/acme.con.com/);
      }
      expect(await filed(fs, "codefox-auth")).toEqual({ SIGNIN_ALLOWED_DOMAINS: "acme.com", HOME_ORG_ID: "org_acme_com", ORG_NAME: "acme.com", BOOTSTRAP_ADMIN_EMAIL: owner });
      again.runner.expectCall(["rm", "-f", STATE]);
    }
  });

  test("a script that runs the same line again goes on too, and never changes a secret it made", async () => {
    const fs = disk();
    const line = ["--products", "fennec,pampas", "--domain", "acme.com", "--admin-email", "ada@acme.com", "--non-interactive", "--no-ip-lookup"];
    expect((await install(line, { fs, runner: server({ failsOnce: PULL }), answers: null, points: ["acme.com"] })).code).toBe(1);
    const made = secretsIn(await fs.readFile("/opt/codefox-crm/.env"));
    expect(made.length).toBeGreaterThan(5);
    const again = await install(line, { fs, answers: null, points: ["acme.com"] });
    expect(again.code).toBe(0);
    expect(again.said).toContain("already done");
    // A log is kept: it says how to see the sign-in link, not the link.
    expect(again.said).toContain("foxden admin");
    expect(again.said).not.toContain("token=");
    expect(secretsIn(await fs.readFile("/opt/codefox-crm/.env"))).toEqual(made);
  });

  test("one an older foxden stopped goes on as well: every step again, over what is there", async () => {
    const fs = disk();
    fs.seed(STATE, JSON.stringify({ version: 1, startedAt: "2026-11-20T10:00:00.000Z", completedStepIds: ["firewall", "fennec:apt-deps"], answers: { domain: "acme.com", adminEmail: "ada@acme.com" }, products: ["fennec", "management"] }), 0o600);
    const { code, said, asked, runner } = await install([], { fs, answers: [], points: ["acme.com"] });
    expect(code).toBe(0);
    expect(asked).toEqual([]);
    expect(said).toContain("Going on with the install that stopped: Customers and Admin at acme.com.");
    runner.expectCall((a) => a[0] === "apt-get" && a.includes("install"));
  });

  test("a container Docker made and left off, after a ^C while it was swapping it, is started", async () => {
    const { code, runner } = await install([], { fs: disk(), runner: server({ leavesOneOff: true }), answers: [["fennec"], "acme.com", "ada@acme.com", true], points: ["acme.com"] });
    expect(code).toBe(0);
    expect(runner.calls.filter(({ argv }) => /\/opt\/codefox-crm .*up -d --remove-orphans$/.test(argv.join(" ")))).toHaveLength(2);
  });

  test("another app named: which of the two comes first is the person's choice", async () => {
    const fs = disk();
    await install([], { fs, runner: server({ failsOnce: PULL }), answers: [["fennec", "pampas"], "acme.com", "ada@acme.com", true], points: ["acme.com"] });
    const { asked, said } = await install(["--products", "corsac"], { fs, picked: true, answers: ["leave", false], points: ["acme.com"] });
    expect(kinds(asked)).toEqual(["select", "confirm"]);
    expect(said).toContain("https://sign.acme.com");
  });
});

test("a domain is understood however it is typed or pasted", () => {
  for (const typed of ["acme.com", " Acme.COM ", "https://www.acme.com/about?x=1", "http://acme.com:8080", "crm.acme.com", "ada@acme.com", "acme.com."]) expect(domainFrom(typed)).toBe("acme.com");
  expect(domainFrom("apps.acme.com")).toBe("apps.acme.com");
  expect(domainFrom("https://bücher.example")).toBe("xn--bcher-kva.example");
});
