/**
 * Vultr's own promises, beyond the contract every provider shares
 * (cloud-providers.test.ts): the resources it makes and the attributes that
 * matter on each, the one credential and how a wrong one is caught, and the
 * words a Vultr failure turns into. Read off what the provider returns — no
 * Terraform, no network.
 */
import { describe, expect, test } from "bun:test";
import { fullDocument } from "../../src/cloud/create.ts";
import { vultr } from "../../src/cloud/providers/vultr.ts";
import { COMMON_VARIABLES } from "../../src/cloud/providers/types.ts";
import { readServer } from "../../src/cloud/workspace.ts";
import type { CommandRunner } from "../../src/ports/runner.ts";
import { cloud, CLOUD, HOME, machine, type Tf } from "../support/cloud-harness.ts";
import { FakeFs } from "../support/fake-runner.ts";

const doc: Tf = vultr.document();
const instance = doc.resource.vultr_instance!.this!;
const rules = Object.values<Tf>(doc.resource.vultr_firewall_rule!);

/** vultr_instance's ForceNew arguments in v2.32.0's schema (resource_vultr_instance.go). */
const REPLACE_ON_CHANGE = [
  "region", "app_id", "image_id", "os_id", "script_id", "ipxe_chain_url", "disable_public_ipv4", "vpc_only",
  "ssh_key_ids", "snapshot_id", "user_data", "hostname", "reserved_ip_id", "user_scheme", "app_variables", "block_devices",
];

describe("vultr: the document", () => {
  test("pins vultr/vultr 2.32.0, and the provider block reads its key from the environment", () => {
    expect(doc.terraform.required_providers).toEqual({ vultr: { source: "vultr/vultr", version: "2.32.0" } });
    expect(vultr.terraform).toEqual({ source: "vultr/vultr", version: "2.32.0" });
    expect(doc.provider).toEqual({ vultr: {} });
    expect(JSON.stringify(doc)).not.toContain("api_key");
    expect(JSON.stringify(doc)).not.toContain("VULTR_API_KEY");
  });

  test("a wrong key fails at plan: the account is read before anything is made", () => {
    expect(doc.data).toEqual({ vultr_account: { this: {} } });
  });

  test("makes one server, its SSH key, its firewall group and six rules — nothing else", () => {
    expect(Object.keys(doc.resource).sort()).toEqual(["vultr_firewall_group", "vultr_firewall_rule", "vultr_instance", "vultr_ssh_key"]);
    for (const type of ["vultr_firewall_group", "vultr_instance", "vultr_ssh_key"]) expect(Object.keys(doc.resource[type]!)).toEqual(["this"]);
    expect(rules).toHaveLength(6);
  });

  test("lets in TCP 22, 80 and 443 from anywhere, over IPv4 and IPv6", () => {
    for (const port of ["22", "80", "443"]) {
      expect(rules).toContainEqual({ firewall_group_id: "${vultr_firewall_group.this.id}", protocol: "tcp", ip_type: "v4", subnet: "0.0.0.0", subnet_size: 0, port });
      expect(rules).toContainEqual({ firewall_group_id: "${vultr_firewall_group.this.id}", protocol: "tcp", ip_type: "v6", subnet: "::", subnet_size: 0, port });
    }
    expect(new Set(rules.map((r) => r.port))).toEqual(new Set(["22", "80", "443"]));
  });

  test("and everything out: the group (which filters inbound only) is the server's, and nothing in the document limits egress", () => {
    expect(instance.firewall_group_id).toBe("${vultr_firewall_group.this.id}");
    expect(doc.resource.vultr_firewall_group!.this).toEqual({ description: "${var.name}" });
    for (const rule of rules) expect(Object.keys(rule).sort()).toEqual(["firewall_group_id", "ip_type", "port", "protocol", "subnet", "subnet_size"]);
  });

  test("boots Ubuntu 24.04 x64 with the chosen name, region and type", () => {
    expect(instance.os_id).toBe(2284);
    expect(instance.label).toBe("${var.name}");
    expect(instance.hostname).toBe("${var.name}");
    expect(instance.region).toBe("${var.region}");
    expect(instance.plan).toBe("${var.instance_type}");
  });

  test("hands cloud-init over as plain text — the provider base64-encodes it itself", () => {
    expect(instance.user_data).toBe("${var.user_data}");
    expect(JSON.stringify(doc)).not.toMatch(/base64/);
  });

  test("the SSH key is uploaded trimmed and given to the server", () => {
    expect(doc.resource.vultr_ssh_key!.this).toEqual({ name: "${var.name}", ssh_key: "${trimspace(var.ssh_public_key)}" });
    expect(instance.ssh_key_ids).toEqual(["${vultr_ssh_key.this.id}"]);
  });

  test("never rebuilds: every replace-on-change argument it sets is ignored, save the region a server is named by", () => {
    const lifecycle = instance.lifecycle as { ignore_changes: string[] };
    expect(lifecycle.ignore_changes).toEqual(expect.arrayContaining(["user_data", "ssh_key_ids", "os_id", "hostname"]));
    for (const arg of Object.keys(instance)) {
      if (REPLACE_ON_CHANGE.includes(arg) && arg !== "region") expect(lifecycle.ignore_changes).toContain(arg);
    }
  });

  test("the disk comes with the type, so disk_gb is never read and costs nothing apart", () => {
    expect(JSON.stringify(doc)).not.toContain("var.disk_gb");
    for (const t of vultr.types) expect(t.includedDiskGb).toBeGreaterThan(0);
    expect(vultr.pricing.diskPerGbMonthUsd).toBeNull();
    expect(vultr.minDiskGb).toBe(0);
  });

  test("answers with the server's own IPv4 and its id, in plain text", () => {
    expect(doc.output).toEqual({
      ipv4: { value: "${vultr_instance.this.main_ip}" },
      server_id: { value: "${vultr_instance.this.id}" },
    });
    // No reserved IP is made, so none is billed.
    expect(doc.resource.vultr_reserved_ip).toBeUndefined();
    expect(vultr.pricing.staticIpMonthlyUsd).toBe(0);
  });

  test("declares no variables of its own; foxden declares the common six", () => {
    expect(doc.variable).toBeUndefined();
    const full = fullDocument(vultr) as { variable: Record<string, unknown> };
    expect(Object.keys(full.variable).sort()).toEqual([...COMMON_VARIABLES].sort());
  });
});

describe("vultr: renting and giving back through vultr-cli's key", () => {
  const A = `FAKEVULTRKEY${"C3".repeat(12)}`;
  const B = `FAKEVULTRKEY${"D4".repeat(12)}`;
  const CREATE = ["create", "--provider", "vultr", "--region", "fra", "--products", "fennec", "--address", "own", "--yes", "--json"];
  const vultrCloud = async (args: string[], fs: FakeFs, runner: CommandRunner, env: Record<string, string> = {}) => {
    const got = await cloud(args, { env: { HOME, ...env }, fs, runner });
    return { ...got, all: got.out + got.err };
  };

  test("rents through the key in vultr-cli's file: handed to Terraform as VULTR_API_KEY, the name kept, no copy made", async () => {
    const fs = new FakeFs();
    fs.seed(`${HOME}/.config/vultr-cli.yaml`, `api-key: ${A}\n`);
    const m = machine(fs);
    const got = await vultrCloud(CREATE, fs, m.runner);
    expect(got.code).toBe(0);
    expect(m.envOf("plan").VULTR_API_KEY).toBe(A);
    expect(m.envOf("apply").VULTR_API_KEY).toBe(A);
    const server = await readServer(fs, CLOUD, "foxden-fennec");
    expect(server?.account).toBe("vultr-cli");
    expect(got.all).not.toContain(A);
    for (const c of m.calls) expect(c.argv.join(" ")).not.toContain(A);
    expect(await fs.exists(`${CLOUD}/credentials/vultr.env`)).toBe(false);

    // Given back through the same key.
    const d = machine(fs);
    const gone = await vultrCloud(["destroy", "foxden-fennec", "--yes", "--json"], fs, d.runner);
    expect(gone.code).toBe(0);
    expect(d.envOf("apply").VULTR_API_KEY).toBe(A);
  });

  test("VULTR_API_KEY in the shell is the one used, and --account vultr-cli beside it is refused, not mixed", async () => {
    const fs = new FakeFs();
    fs.seed(`${HOME}/.config/vultr-cli.yaml`, `api-key: ${A}\n`);
    const m = machine(fs);
    const got = await vultrCloud(CREATE, fs, m.runner, { VULTR_API_KEY: B });
    expect(got.code).toBe(0);
    expect(m.envOf("plan").VULTR_API_KEY).toBe(B);
    expect((await readServer(fs, CLOUD, "foxden-fennec"))?.account).toBeUndefined();

    const none = machine(fs);
    const clash = await vultrCloud([...CREATE, "--name", "foxden-x", "--account", "vultr-cli"], fs, none.runner, { VULTR_API_KEY: B });
    expect(clash.code).toBe(2);
    expect(clash.doc?.error).toContain('VULTR_API_KEY is set here too, and --account "vultr-cli" says another value');
    expect(none.calls).toHaveLength(0);
  });

  test("providers --json names both, the shell's first, and never a key", async () => {
    const fs = new FakeFs();
    fs.seed(`${HOME}/.config/vultr-cli.yaml`, `api-key: ${A}\n`);
    const got = await vultrCloud(["providers", "vultr", "--json"], fs, machine(fs).runner, { VULTR_API_KEY: B });
    expect(got.doc?.accounts).toEqual([
      { name: "VULTR_API_KEY", label: "VULTR_API_KEY in this shell", where: null, active: true, region: null },
      { name: "vultr-cli", label: "vultr-cli's API key", where: "~/.config/vultr-cli.yaml", active: false, region: null },
    ]);
    expect(got.all).not.toContain(A);
    expect(got.all).not.toContain(B);
  });
});
