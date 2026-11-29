/**
 * H15, the fresh-install drill's plan layer: `foxden init` for Arctic, Fennec
 * and Library on a fresh box, in process (FakeRunner and FakeFs: no Docker, server or network), and what a stranger's
 * company brain depends on, read back from the `.env` file each product was given.
 *
 * Proven elsewhere and not restated: the link derivation and its bytes (`unit/link-table.test.ts`, `unit/links.test.ts`),
 * the multi-product plan and Admin's pairing for crm+admin (`init.test.ts`). This file adds the selection the brain needs
 * and the links between those products in particular. What the drill found missing is written as `test.failing`: green
 * while the gap stands, red the day it is closed, so whoever closes it turns it into an ordinary test.
 *
 * With `FOXDEN_DRILL_OUT` set (scripts/fresh-install-drill.sh), each product's `.env` and staged compose file are copied
 * there, so the stack layer can give Library the environment its container would get (`docker compose config`).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, test } from "bun:test";
import { FEED_SUFFIX, linksByScheme } from "../../packages/shared/src/env/links.ts";
import { run } from "../../src/commands/init/apply.ts";
import { productHost } from "../../src/commands/init/plan.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { FakeFs, FakeRunner } from "../support/fake-runner.ts";
import { initBoxScript } from "../support/init-box.ts";
import { ok } from "../support/ops-box.ts";

const REPO = path.join(import.meta.dir, "../../../..");
const DOMAIN = "example.com";
const OWNER = "ops@example.com";

/** What the operator asks for (Arctic, Fennec, Library); Admin joins them on its own. Manifest ids. */
const INSTALLED = ["recall", "fennec", "library", "management"] as const;
type Id = (typeof INSTALLED)[number];
const manifests = Object.fromEntries(INSTALLED.map((id) => [id, loadManifest(id)])) as Record<Id, ReturnType<typeof loadManifest>>;

const ARGS = [
  "--non-interactive",
  "--products", "arctic,crm,library",
  "--domain", DOMAIN,
  "--admin-email", OWNER,
  "--registry-username", "codefox-bot",
  "--registry-token-file", "/run/secrets/token",
  "--google-client-id", "1234567890-abc.apps.googleusercontent.com",
  "--google-client-secret-file", "/run/secrets/google",
  "--org-name", "Example Ltd",
  "--resend-from-email", "signin@example.com",
  "--resend-api-key-file", "/run/secrets/resend",
  "--basic-auth-user", "arctic",
  "--basic-auth-pass-file", "/run/secrets/pass",
];

function freshBox(): FakeFs {
  const fs = new FakeFs();
  fs.seed("/etc/os-release", 'ID=ubuntu\nVERSION_ID="24.04"\nVERSION_CODENAME=noble\n', 0o644);
  for (const id of INSTALLED) {
    const m = manifests[id];
    fs.seed(`${m.installDir}/.env.example`, readFileSync(path.join(REPO, m.envExample), "utf8"), 0o644);
  }
  fs.seed("/run/secrets/token", "ghp_drill_token\n", 0o600);
  fs.seed("/run/secrets/google", "GOCSPX-drill\n", 0o600);
  fs.seed("/run/secrets/resend", "re_drill_1234567890123456\n", 0o600);
  fs.seed("/run/secrets/pass", "drill-basic-auth-pass\n", 0o600);
  return fs;
}

const fakeFetch = (async (url: string | URL) => {
  if (url.toString().includes("ghcr.io")) return { ok: true, status: 200 } as unknown as Response;
  return { ok: true, json: async () => ({ ok: true, db: true, version: "abc1234" }) } as unknown as Response;
}) as unknown as typeof fetch;

/** `KEY=value` lines as the box holds them, quotes taken off; a commented-out key is absent. */
function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (m) out[m[1]!] = m[2]!.replace(/^"(.*)"$/, "$1");
  }
  return out;
}

/** One install, read by every test below: what `init` said, and each product's `.env`. */
async function install() {
  const fs = freshBox();
  // A box sized for all four (the manifests' floors add up to 17 GB of memory and 142 GB of disk), and Arctic's edge
  // gate, whose password is hashed in a container, given a whole bcrypt hash back.
  const runner = new FakeRunner([
    { match: (a) => a[0] === "free", result: ok(`Mem: ${32 * 1024 ** 3} 1 1\n`) },
    { match: (a) => a[0] === "df", result: ok(`Avail\n${300 * 1024 ** 3}\n`) },
    { match: (a) => a[0] === "docker" && a[1] === "run", result: ok(`$2a$14$${"a".repeat(53)}\n`) },
    ...initBoxScript(),
  ]);
  const said: string[] = [];
  const real = { log: console.log, out: process.stdout.write.bind(process.stdout), err: process.stderr.write.bind(process.stderr) };
  console.log = (...a: unknown[]) => void said.push(a.map(String).join(" "));
  process.stdout.write = ((c: string) => (said.push(String(c)), true)) as typeof process.stdout.write;
  process.stderr.write = ((c: string) => (said.push(String(c)), true)) as typeof process.stderr.write;
  let code: number;
  try {
    code = await run(ARGS, { runner, fs, fetchImpl: fakeFetch, sleep: async () => undefined, env: {} });
  } finally {
    console.log = real.log;
    process.stdout.write = real.out;
    process.stderr.write = real.err;
  }
  const env = {} as Record<Id, Record<string, string>>;
  for (const id of INSTALLED) {
    const at = `${manifests[id].installDir}/.env`;
    env[id] = (await fs.exists(at)) ? parseEnvFile(await fs.readFile(at)) : {};
  }
  return { code, said: said.join("\n"), env, fs };
}

const box = await install();
const isSet = (v: string | undefined) => (v ?? "").trim() !== "";
/** Each product's address: its subdomain of the one base domain (Arctic joins the shared ingress as `meet`). */
const HOSTS: Record<Id, string> = { recall: `meet.${DOMAIN}`, fennec: productHost(manifests.fennec, DOMAIN), library: productHost(manifests.library, DOMAIN), management: productHost(manifests.management, DOMAIN) };
const origin = (id: Id) => `https://${HOSTS[id]}`;

const out = process.env.FOXDEN_DRILL_OUT;
if (out) {
  for (const id of INSTALLED) {
    const dir = path.join(out, id);
    mkdirSync(dir, { recursive: true });
    const m = manifests[id];
    writeFileSync(path.join(dir, ".env"), await box.fs.readFile(`${m.installDir}/.env`), { mode: 0o600 });
    for (const name of ["docker-compose.deploy.yml", "docker-compose.yml"]) {
      const at = `${m.installDir}/${name}`;
      if (await box.fs.exists(at)) writeFileSync(path.join(dir, name), await box.fs.readFile(at));
    }
  }
}

describe("H15 plan layer: foxden init for Arctic, Fennec and Library on a fresh box", () => {
  test("init finishes, Admin joins without being asked, and every product answers", () => {
    expect(box.code).toBe(0);
    expect(box.said.includes("Admin added"), "init says Admin joined").toBe(true);
    for (const id of INSTALLED) {
      expect(Object.keys(box.env[id]).length).toBeGreaterThan(0);
      expect(box.said.includes(`${origin(id)} answered over https`), `${manifests[id].name} answers at ${origin(id)}`).toBe(true);
    }
  });

  test("every box-key link between them is wired, both ends alike, with the sender's address where it has one", () => {
    const among = linksByScheme("box-key-file").filter((l) => (INSTALLED as readonly string[]).includes(l.from) && (INSTALLED as readonly string[]).includes(l.to));
    // Pinned, so a new link between these products is a decision this drill hears about.
    expect(among.map((l) => l.id)).toEqual(["arctic->fennec", "arctic->library", "fennec-files->library", "management-files->library", "fennec->library"]);
    for (const link of among) {
      const from = box.env[link.from as Id][link.keys[link.from]!];
      const to = box.env[link.to as Id][link.keys[link.to]!];
      expect(isSet(from), `${link.id}: ${link.from}'s ${link.keys[link.from]}`).toBe(true);
      expect(to, `${link.id}: both ends`).toBe(from);
      if (link.url) expect(box.env[link.from as Id][link.url.key]).toBe(`${origin(link.to as Id)}${link.url.path}`);
    }
  });

  test("each product knows where the others are: Arctic finds Library and Fennec, Library finds Fennec and Arctic", () => {
    expect(box.env.recall.LIBRARY_ORIGIN).toBe(origin("library"));
    expect(box.env.recall.FENNEC_ORIGIN).toBe(origin("fennec"));
    expect(box.env.library.FENNEC_ORIGIN).toBe(origin("fennec"));
    expect(box.env.library.RECALL_ORIGIN).toBe(origin("recall"));
    expect(box.env.fennec.LIBRARY_ORIGIN).toBe(origin("library"));
    for (const id of ["recall", "fennec", "library"] as const) expect(box.env.management[`${FEED_SUFFIX[id]}_ORIGIN`]).toBe(origin(id));
  });

  test("each product is paired with Admin on its own secret, which is how Library reaches AI and who manages people", () => {
    const admin = box.env.management;
    expect(admin.APP_ORIGIN).toBe(origin("management"));
    const secrets = new Set<string>();
    for (const id of ["recall", "fennec", "library"] as const) {
      const e = box.env[id];
      expect(e.CODEFOX_AUTH_ORIGIN).toBe(admin.APP_ORIGIN);
      expect(e.CODEFOX_AUTH_ISSUER).toBe(admin.APP_ORIGIN);
      expect(isSet(e.CODEFOX_AUTH_FEED_SECRET)).toBe(true);
      expect(e.CODEFOX_AUTH_FEED_SECRET).toBe(admin[`FEED_SECRET_${FEED_SUFFIX[id]}`]);
      secrets.add(e.CODEFOX_AUTH_FEED_SECRET!);
    }
    expect(secrets.size).toBe(3);
    expect(box.env.library.PEOPLE_MANAGED_BY).toBe("admin");
    expect(box.env.fennec.PEOPLE_MANAGED_BY).toBe("admin");
  });

  test("nothing a manifest generates or fixes is left for a person to fill", () => {
    for (const id of INSTALLED) {
      for (const row of manifests[id].env) {
        if (row.kind !== "generated" && row.kind !== "fixed") continue;
        expect(isSet(box.env[id][row.key]), `${manifests[id].name}'s ${row.key}`).toBe(true);
      }
    }
  });

  // H15 finding D1, closed: the `fennec->library` link. Without it Library cannot ask Fennec whose call it is (every call
  // waits "Fennec is not paired"), Fennec makes no client spaces there, and the brain's client pages and briefings have
  // nowhere to live. Test 2 proves the link like the others; this names what the brain needs from it.
  test("Library and Fennec are paired: LIBRARY_FENNEC_SECRET set, and the same, on both", () => {
    expect(isSet(box.env.library.LIBRARY_FENNEC_SECRET)).toBe(true);
    expect(box.env.fennec.LIBRARY_FENNEC_SECRET).toBe(box.env.library.LIBRARY_FENNEC_SECRET);
  });

  // H15 finding F4, closed: Arctic's passphrase answer was applied to every product, so all four backed up under
  // /etc/foxden/arctic-backup.pass and the hand-over listed that one file four times as "the only key to its backups".
  test("each product's backups have their own key, and the hand-over lists each file once", async () => {
    const files = INSTALLED.map((id) => box.env[id].BACKUP_PASSPHRASE_FILE);
    // Arctic keeps its wizard answer (here the default, arctic-backup.pass); each other product its own default.
    expect(files).toEqual(["/etc/foxden/arctic-backup.pass", "/etc/foxden/fennec-backup.pass", "/etc/foxden/library-backup.pass", "/etc/foxden/management-backup.pass"]);
    for (const file of files) {
      expect(box.fs.modeOf(file!), file).toBe(0o600);
      expect((await box.fs.readFile(file!)).trim(), file).toMatch(/^[0-9a-f]{64}$/);
    }
    const escrow = box.said.slice(box.said.indexOf("These cannot be recovered"), box.said.indexOf("Backups:"));
    for (const file of files) expect(escrow.split(`${file}  (the only key to its backups)`), file).toHaveLength(2);
  });

  // H15 finding D2, closed: Library derives SEED_OWNER_EMAIL from the admin's address, as Fennec, Corsac, Pampas and Cape
  // do. Left unset, Library's only door with Admin paired (Codefox's) refused the owner's first sign-in
  // (`setup_required`), and the hand-over named no first sign-in for it. Its line is the one Corsac, Pampas and Cape get.
  test("Library's first admin is named, so the owner's first sign-in through Admin makes it", () => {
    expect(box.env.library.SEED_OWNER_EMAIL).toBe(OWNER);
    const handover = box.said.slice(box.said.indexOf("First sign-in:"));
    expect(handover, "the hand-over names Vulpes' first sign-in").toMatch(/Vulpes +open it once as ops@example\.com before your team does: that first sign-in sets it up/);
  });
});
