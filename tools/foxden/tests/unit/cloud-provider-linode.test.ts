/**
 * What the shared contract (cloud-providers.test.ts) cannot say about Linode:
 * the two resources and the read it makes, and the attributes on them that a
 * first `apply` — or a later one — would trip on: the firewall attached in the
 * create call, cloud-init base64-encoded through Metadata, the five
 * replace-on-change attributes ignored, a firewall label that fits 32
 * characters for every server name foxden admits, and a token checked at
 * `plan`. Read off the document, no Terraform, no network. Then the accounts
 * found on this machine: linode-cli's users and the plugin's own profiles.
 */
import { describe, expect, test } from "bun:test";
import { linode } from "../../src/cloud/providers/linode.ts";
import { isServerName } from "../../src/cloud/workspace.ts";
import { cloud, machine, type Tf } from "../support/cloud-harness.ts";

const doc: Tf = linode.document();
const firewall = doc.resource.linode_firewall.this;
const server = doc.resource.linode_instance.this;

/** Terraform's `trimsuffix(substr(name, 0, 29), "-")` followed by "-fw", in JS. */
function firewallLabel(name: string): string {
  const cut = name.slice(0, 29);
  return `${cut.endsWith("-") ? cut.slice(0, -1) : cut}-fw`;
}

describe("linode: the document", () => {
  test("pins linode/linode 4.7.0 and leaves the token to the environment", () => {
    expect(doc.terraform.required_providers).toEqual({ linode: { source: "linode/linode", version: "4.7.0" } });
    expect(doc.provider).toEqual({ linode: {} });
    expect(doc.variable).toBeUndefined();
  });

  test("makes a firewall and a Linode, and reads the token's profile at plan", () => {
    expect(Object.keys(doc.resource).sort()).toEqual(["linode_firewall", "linode_instance"]);
    expect(doc.data).toEqual({ linode_profile: { this: {} } });
  });

  test("firewall: 22, 80 and 443 in from anywhere, IPv4 and IPv6; everything out", () => {
    expect(firewall.inbound_policy).toBe("DROP");
    expect(firewall.outbound_policy).toBe("ACCEPT");
    expect(firewall.outbound).toBeUndefined();
    expect(firewall.inbound.map((r: Tf) => r.ports)).toEqual(["22", "80", "443"]);
    for (const rule of firewall.inbound) {
      expect(rule.action).toBe("ACCEPT");
      expect(rule.protocol).toBe("TCP");
      expect(rule.ipv4).toEqual(["0.0.0.0/0"]);
      expect(rule.ipv6).toEqual(["::/0"]);
      expect(rule.label.length).toBeGreaterThanOrEqual(3);
      expect(rule.label.length).toBeLessThanOrEqual(32);
    }
  });

  test("the firewall's label fits Linode's 3-32 rule for every server name foxden admits", () => {
    expect(firewall.label).toBe('${trimsuffix(substr(var.name, 0, 29), "-")}-fw');
    const longest = "a".repeat(28);
    expect(isServerName(`${longest}a`)).toBe(false);
    // The last name is not a server name today: should the rule widen, the cut still lands a legal label.
    const cutAtHyphen = `${"a".repeat(28)}-${"b".repeat(11)}`;
    for (const name of ["box", "my-server", longest, `${"a".repeat(26)}-b`, cutAtHyphen]) {
      if (name !== cutAtHyphen) expect(isServerName(name)).toBe(true);
      const label = firewallLabel(name);
      expect(label.length).toBeGreaterThanOrEqual(3);
      expect(label.length).toBeLessThanOrEqual(32);
      expect(label).toMatch(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/);
      expect(label).not.toContain("--");
    }
    expect(firewallLabel("my-server")).toBe("my-server-fw");
    expect(firewallLabel(longest)).toBe(`${longest}-fw`);
    expect(firewallLabel(cutAtHyphen)).toBe(`${"a".repeat(28)}-fw`);
  });

  test("the Linode: Ubuntu 24.04, the operator's key, cloud-init base64 through Metadata, firewall at create", () => {
    expect(server.label).toBe("${var.name}");
    expect(server.region).toBe("${var.region}");
    expect(server.type).toBe("${var.instance_type}");
    expect(server.image).toBe("linode/ubuntu24.04");
    expect(server.authorized_keys).toEqual(["${trimspace(var.ssh_public_key)}"]);
    expect(server.metadata).toEqual([{ user_data: "${base64encode(var.user_data)}" }]);
    expect(server.interface_generation).toBe("legacy_config");
    expect(server.firewall_id).toBe("${linode_firewall.this.id}");
    expect(server.root_pass).toBeUndefined();
    expect(server.user_data).toBeUndefined();
  });

  test("a re-apply never rebuilds the box: every replace-on-change attribute that could move is ignored", () => {
    expect([...server.lifecycle.ignore_changes].sort()).toEqual(
      ["authorized_keys", "firewall_id", "image", "interface_generation", "metadata"],
    );
  });

  test("answers with the public IPv4 and the Linode's id, plain", () => {
    expect(doc.output).toEqual({
      ipv4: { value: "${linode_instance.this.ip_address}" },
      server_id: { value: "${linode_instance.this.id}" },
    });
  });

  test("the disk comes with the plan: disk_gb is never read, and nothing is billed apart", () => {
    expect(JSON.stringify(doc)).not.toContain("var.disk_gb");
    expect(server.boot_size).toBeUndefined();
    expect(linode.types.every((t) => t.includedDiskGb !== null)).toBe(true);
    expect(linode.pricing.diskPerGbMonthUsd).toBeNull();
    expect(linode.pricing.staticIpMonthlyUsd).toBe(0);
  });
});
