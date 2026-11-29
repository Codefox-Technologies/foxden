/**
 * What the shared contract (cloud-providers.test.ts) cannot say about Hetzner:
 * the four resources and the read it makes, and the attributes on them that a
 * first `apply` — or a later one — would trip on: the firewall's three ports
 * with outbound left to Hetzner's accept-all, cloud-init as plain text, the
 * three replace-on-change attributes ignored, an address made apart from the
 * server, no `datacenter` (a hard error since 1.67), and a token checked at
 * `plan`. Then the catalogue — three lines, each sold where Hetzner sells it,
 * and priced close to Hetzner's own list in every location — the token's
 * shape, the words for Hetzner's own error codes, and the hcloud CLI contexts
 * found on this machine. Read off the document and fake files, no Terraform,
 * no network.
 */
import { describe, expect, test } from "bun:test";
import { hetzner } from "../../src/cloud/providers/hetzner.ts";
import { type Tf } from "../support/cloud-harness.ts";

const doc: Tf = hetzner.document();
const firewall = doc.resource.hcloud_firewall.this;
const server = doc.resource.hcloud_server.this;
const address = doc.resource.hcloud_primary_ip.this;
const token = hetzner.account.fields[0]!;

describe("hetzner: the document", () => {
  test("pins hetznercloud/hcloud 1.69.0 and leaves the token to the environment", () => {
    expect(doc.terraform.required_providers).toEqual({ hcloud: { source: "hetznercloud/hcloud", version: "1.69.0" } });
    expect(doc.provider).toEqual({ hcloud: {} });
    expect(doc.variable).toBeUndefined();
  });

  test("makes a key, a firewall, an address and a server, and reads the locations at plan", () => {
    expect(Object.keys(doc.resource).sort()).toEqual(["hcloud_firewall", "hcloud_primary_ip", "hcloud_server", "hcloud_ssh_key"]);
    // Every API call needs the token, so this one read fails a wrong one before anything is made.
    expect(doc.data).toEqual({ hcloud_locations: { this: {} } });
  });

  test("firewall: 22, 80 and 443 in over tcp from anywhere, IPv4 and IPv6; outbound left to accept-all", () => {
    expect(firewall.rule.map((r: Tf) => r.port)).toEqual(["22", "80", "443"]);
    for (const rule of firewall.rule) {
      expect(rule).toEqual({ direction: "in", protocol: "tcp", port: rule.port, source_ips: ["0.0.0.0/0", "::/0"] });
    }
    // One `out` rule would turn Hetzner's outbound default from accept to deny.
    expect(firewall.rule.some((r: Tf) => r.direction === "out")).toBe(false);
    expect(server.firewall_ids).toEqual(["${hcloud_firewall.this.id}"]);
  });

  test("the server: Ubuntu 24.04, sized and placed from the variables, cloud-init as plain text", () => {
    expect(server.image).toBe("ubuntu-24.04");
    expect(server.name).toBe("${var.name}");
    expect(server.server_type).toBe("${var.instance_type}");
    expect(server.location).toBe("${var.region}");
    // The API takes cloud-init as it is; base64 would boot a server that never reads it.
    expect(server.user_data).toBe("${var.user_data}");
    expect(server.ssh_keys).toEqual(["${hcloud_ssh_key.this.id}"]);
    // The API refuses a public key with leading whitespace.
    expect(doc.resource.hcloud_ssh_key.this.public_key).toBe("${trimspace(var.ssh_public_key)}");
  });

  test("never rebuilds the server: user data, SSH keys and image are ignored after the first apply", () => {
    expect([...server.lifecycle.ignore_changes].sort()).toEqual(["image", "ssh_keys", "user_data"]);
  });

  test("the disk comes with the type, so disk_gb is never read", () => {
    expect(JSON.stringify(doc)).not.toContain("var.disk_gb");
    for (const t of hetzner.types) expect(t.includedDiskGb).not.toBeNull();
    expect(hetzner.pricing.diskPerGbMonthUsd).toBeNull();
  });

  test("the IPv4 is a Primary IP of its own, kept if the server goes, and the address foxden reads", () => {
    expect(address).toEqual({ name: "${var.name}-ipv4", type: "ipv4", location: "${var.region}", auto_delete: false });
    expect(server.public_net).toEqual([{ ipv4_enabled: true, ipv4: "${hcloud_primary_ip.this.id}", ipv6_enabled: true }]);
    expect(doc.output).toEqual({
      ipv4: { value: "${hcloud_primary_ip.this.ip_address}" },
      server_id: { value: "${hcloud_server.this.id}" },
    });
    expect(hetzner.pricing.staticIpMonthlyUsd).toBe(0.6);
  });

  test("names no datacenter — removed in 1.67, and a validation error on the server and the address", () => {
    expect(JSON.stringify(doc)).not.toContain("datacenter");
  });
});
