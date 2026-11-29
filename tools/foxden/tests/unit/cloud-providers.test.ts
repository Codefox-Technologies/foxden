/**
 * The contract every `foxden cloud` provider is held to, read off what each
 * one returns — no Terraform, no network. A provider is data plus one pure
 * function, so everything a first `apply` would trip on that can be known
 * without running one is checked here: the plugin pinned, every variable the
 * document reads declared and supplied, the two outputs foxden reads, a
 * catalogue that can seat one product and the whole suite, and copy a
 * terminal without unicode can print.
 */
import { describe, expect, test } from "bun:test";
import { fullDocument, tfvarsFor } from "../../src/cloud/create.ts";
import { cleanAccounts, probeFor } from "../../src/cloud/detect.ts";
import { PROVIDERS, providerFor } from "../../src/cloud/providers/index.ts";
import { COMMON_VARIABLES, PROVIDER_IDS, type CloudProvider } from "../../src/cloud/providers/types.ts";
import { pickType } from "../../src/cloud/size.ts";
import { demandFor } from "../../src/cloud/sizing.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { asciify } from "../../src/term/render.ts";
import { FakeFs } from "../support/fake-runner.ts";

const ASCII = { unicode: false };
/** One product (Fennec alone), and two with Admin beside them, as `demandFor` sums them. The whole suite
 * (10/20/185) is not required of everyone: a cloud whose disk comes with the server may have none that big,
 * and the command says which clouds do. */
const ONE_PRODUCT = { vcpu: 2, ramGb: 4, diskGb: 41 };
const TWO_PRODUCTS = { vcpu: 6, ramGb: 12, diskGb: 103 };

function referencedVariables(doc: unknown): Set<string> {
  const out = new Set<string>();
  for (const m of JSON.stringify(doc).matchAll(/\bvar\.([a-z_][a-z0-9_]*)/g)) out.add(m[1]!);
  return out;
}

function foldable(text: string): boolean {
  return /^[\x20-\x7e]*$/.test(asciify(ASCII, text));
}

describe("the provider registry", () => {
  test("every id, once, in PROVIDER_IDS order", () => {
    expect(PROVIDERS.map((p) => p.id)).toEqual([...PROVIDER_IDS]);
  });

  test("common names find their provider; anything else finds none", () => {
    expect(providerFor("do")?.id).toBe("digitalocean");
    expect(providerFor("Google")?.id).toBe("gcp");
    expect(providerFor("oci")?.id).toBe("oracle");
    expect(providerFor("akamai")?.id).toBe("linode");
    expect(providerFor(" HETZNER ")?.id).toBe("hetzner");
    expect(providerFor("ovh")).toBeNull();
    expect(providerFor("")).toBeNull();
  });
});

describe.each(PROVIDERS.map((p) => [p.id, p] as [string, CloudProvider]))("%s", (_id, p) => {
  test("says who it is in words a stranger can choose by", () => {
    expect(p.name.length).toBeGreaterThan(2);
    expect(p.blurb.length).toBeGreaterThan(10);
    expect(p.blurb.length).toBeLessThanOrEqual(72);
    expect(p.needs.length).toBeGreaterThan(3);
    expect(p.signUpUrl).toMatch(/^https:\/\//);
    const hints = p.account.fields.flatMap((f) => [f.shapeHint ?? "", f.shellOnly?.hint ?? ""]);
    const ambient = p.account.ambient.map((a) => a.label);
    for (const text of [p.name, p.blurb, p.needs, ...p.account.steps, p.account.permissions, ...p.prerequisites, p.pricing.note ?? "", ...hints, ...ambient]) {
      expect(foldable(text)).toBe(true);
    }
  });

  test("pins its plugin to one exact version", () => {
    expect(p.terraform.source).toMatch(/^[a-z0-9-]+\/[a-z0-9-]+$/);
    expect(p.terraform.version).toMatch(/^\d+\.\d+\.\d+$/);
    const doc = p.document() as { terraform?: { required_providers?: Record<string, { source: string; version: string }>; required_version?: string } };
    const required = Object.values(doc.terraform?.required_providers ?? {});
    expect(required).toEqual([{ source: p.terraform.source, version: p.terraform.version }]);
    expect(doc.terraform?.required_version).toBe(">= 1.5.0");
  });

  test("the document is plain JSON, the same every time", () => {
    const doc = p.document();
    expect(JSON.parse(JSON.stringify(doc))).toEqual(doc);
    expect(JSON.stringify(p.document())).toBe(JSON.stringify(doc));
    expect(Object.keys(doc).sort()).toEqual(expect.arrayContaining(["provider", "resource", "output", "terraform"]));
  });

  test("every variable it reads is declared, and every declared one is supplied", () => {
    const full = fullDocument(p) as { variable: Record<string, { default?: unknown }> };
    const declared = new Set(Object.keys(full.variable));
    for (const name of referencedVariables(p.document())) expect(declared.has(name)).toBe(true);
    const tfVars = Object.fromEntries(p.account.fields.filter((f) => f.tfVar).map((f) => [f.tfVar!, "x"]));
    const values = tfvarsFor(
      { name: "box", region: p.regions[0]?.id ?? "r", type: p.types[0]?.name ?? "t", diskGb: 60, sshPublicKey: "ssh-ed25519 AAAA k", userData: "#cloud-config\n" },
      tfVars,
    );
    for (const name of declared) {
      if (full.variable[name]!.default === undefined) expect(Object.keys(values)).toContain(name);
    }
    // Its own variables are its account fields' — nothing else can be supplied.
    const ownVars = (p.document() as { variable?: Record<string, { default?: unknown }> }).variable ?? {};
    const own = Object.keys(ownVars);
    for (const name of own) expect(Object.keys(tfVars)).toContain(name);
    for (const name of own) expect((COMMON_VARIABLES as readonly string[]).includes(name)).toBe(false);
    // A field that may be absent (optional, or covered by an ambient sign-in) is a variable with a default.
    for (const f of p.account.fields) {
      if (f.tfVar && (f.optional || f.ambientCovers)) expect(ownVars[f.tfVar]!.default).toBeDefined();
    }
  });

  test("reads the server's key, its cloud-init, its name, region and type", () => {
    const used = referencedVariables(p.document());
    for (const name of ["name", "region", "instance_type", "user_data"]) expect(used.has(name)).toBe(true);
    // cloud-init gives deploy its key everywhere; the cloud's own key store holds it too, save where that
    // would spread it (Scaleway puts a Project's every key on root of every Instance in it).
    expect(used.has("ssh_public_key")).toBe(p.id !== "scaleway");
    // A disk sized apart from the type is sized from disk_gb; one that comes with it is not.
    const sized = p.types.some((t) => t.includedDiskGb === null);
    expect(used.has("disk_gb")).toBe(sized);
  });

  test("answers with the two outputs foxden reads", () => {
    const outputs = (p.document() as { output?: Record<string, { value?: unknown; sensitive?: boolean }> }).output ?? {};
    expect(Object.keys(outputs)).toEqual(expect.arrayContaining(["ipv4", "server_id"]));
    expect(outputs.ipv4!.sensitive).toBeUndefined();
    expect(typeof outputs.ipv4!.value).toBe("string");
  });

  test("never rebuilds the server because cloud-init or the image changed", () => {
    expect(JSON.stringify(p.document())).toContain("ignore_changes");
  });

  test("opens SSH and the web, and nothing in the document is a credential", () => {
    const text = JSON.stringify(p.document());
    for (const port of ["22", "80", "443"]) expect(text).toMatch(new RegExp(`\\b${port}\\b`));
    for (const field of p.account.fields) {
      // A secret reaches Terraform as its own environment, never as a variable in a file.
      if (field.secret) expect(field.tfVar).toBeUndefined();
      expect(field.env).toMatch(/^[A-Z][A-Z0-9_]*$/);
      expect(foldable(field.label)).toBe(true);
    }
    expect(text).not.toMatch(/-----BEGIN|AKIA[0-9A-Z]{16}|dop_v1_[a-f0-9]{8}/);
  });

  test("first-boot commands, if any, are argv lists — never shell text", () => {
    for (const argv of p.bootCommands ?? []) {
      expect(argv.length).toBeGreaterThan(0);
      for (const word of argv) expect(word).toMatch(/^[A-Za-z0-9_./:=+,-]+$/);
    }
  });

  test("finds the accounts this machine is signed in to by reading its CLI's own files", () => {
    expect(typeof p.account.detect).toBe("function");
  });

  test("on a machine with nothing on it, on every system, finds nothing", async () => {
    const env = { HOME: "/home/op", USERPROFILE: "C:/Users/op", APPDATA: "C:/Users/op/AppData/Roaming", LOCALAPPDATA: "C:/Users/op/AppData/Local" };
    for (const platform of ["linux", "darwin", "win32"]) {
      expect(await p.account.detect!(probeFor(new FakeFs(), env, platform))).toEqual([]);
    }
  });

  test("on a machine where every file is garbage, finds nothing usable and never throws", async () => {
    const garbage = new FakeFs();
    garbage.exists = async () => true;
    garbage.readFile = async () => "\u0000{[ not: any: format\n[[\n=\n";
    garbage.listDir = async () => ["config_default", "\u001b[2J"];
    const found = await p.account.detect!(probeFor(garbage, { HOME: "/home/op" }, "linux"));
    // Whatever survives is only what a file's mere presence says (a sign-in the plugin reads itself).
    for (const a of cleanAccounts(p, found)) expect(Object.keys(a.values)).toEqual([]);
  });

  test("tells a newcomer where to get the credential, step by step", () => {
    expect(p.account.fields.length).toBeGreaterThan(0);
    expect(p.account.steps.length).toBeGreaterThanOrEqual(4);
    expect(p.account.steps.length).toBeLessThanOrEqual(8);
    expect(p.account.steps.at(-1)).toMatch(/paste it here\.$/);
    expect(p.account.steps.some((s) => /https:\/\//.test(s))).toBe(true);
    expect(p.account.permissions.length).toBeGreaterThan(10);
  });

  test("regions: a handful, each once, in words", () => {
    // Not every cloud is on every continent (Scaleway is Europe's alone); the wizard puts the
    // operator's own first, and says where each one is.
    expect(p.regions.length).toBeGreaterThanOrEqual(3);
    expect(p.regions.length).toBeLessThanOrEqual(14);
    expect(new Set(p.regions.map((r) => r.id)).size).toBe(p.regions.length);
    for (const r of p.regions) {
      expect(r.id).toMatch(/^[a-z0-9-]+$/);
      expect(foldable(r.label)).toBe(true);
      // Place first, in ASCII: "Germany, Falkenstein".
      expect(r.label).toMatch(/^[\x20-\x7e]+$/);
    }
  });

  test("types: ascending by price, each once, priced and sized", () => {
    expect(new Set(p.types.map((t) => t.name)).size).toBe(p.types.length);
    for (let i = 1; i < p.types.length; i++) expect(p.types[i]!.priceMonthlyUsd).toBeGreaterThanOrEqual(p.types[i - 1]!.priceMonthlyUsd);
    for (const t of p.types) {
      expect(t.vcpu).toBeGreaterThanOrEqual(2);
      expect(t.ramGb).toBeGreaterThanOrEqual(4);
      expect(t.priceMonthlyUsd).toBeGreaterThan(0);
    }
    expect(p.pricing.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const sized = p.types.some((t) => t.includedDiskGb === null);
    if (sized) expect(p.pricing.diskPerGbMonthUsd).toBeGreaterThan(0);
  });

  test("every region seats one product; per-type regions name real regions; price factors are sane", () => {
    const ids = new Set(p.regions.map((r) => r.id));
    for (const t of p.types) for (const r of t.regions ?? []) expect(ids.has(r)).toBe(true);
    for (const r of p.regions) {
      expect(pickType(p, ONE_PRODUCT, r.id)).not.toBeNull();
      if (r.priceFactor !== undefined) {
        expect(r.priceFactor).toBeGreaterThan(0.5);
        expect(r.priceFactor).toBeLessThan(2);
      }
    }
  });

  test("seats one product, and two with Admin beside them", () => {
    const one = pickType(p, ONE_PRODUCT);
    const two = pickType(p, TWO_PRODUCTS);
    expect(one).not.toBeNull();
    expect(two).not.toBeNull();
    expect(two!.estimateMonthlyUsd).toBeGreaterThanOrEqual(one!.estimateMonthlyUsd);
    expect(one!.diskGb).toBeGreaterThanOrEqual(ONE_PRODUCT.diskGb);
  });

  test("every type says how much of its CPU it can keep busy", () => {
    for (const t of p.types) expect(["burstable", "shared", "dedicated"]).toContain(t.cpu);
  });

  test("Arctic, at every size, gets steady CPU: somewhere always, and never a burstable type", () => {
    const recall = loadManifest("recall");
    for (const tier of recall.sizing.tiers) {
      const demand = demandFor([recall], tier.id);
      expect(demand.sustainedCpu).toBe(true);
      expect(pickType(p, demand), `${p.id} ${tier.id}`).not.toBeNull();
      for (const r of p.regions) {
        const here = pickType(p, demand, r.id);
        if (here !== null) expect(here.type.cpu, `${p.id} ${r.id} ${tier.id}`).not.toBe("burstable");
      }
    }
  });
});
