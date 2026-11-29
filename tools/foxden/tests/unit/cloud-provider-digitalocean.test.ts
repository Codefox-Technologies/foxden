/**
 * DigitalOcean's own promises, beyond the contract every provider shares
 * (cloud-providers.test.ts): the resources and the attributes that matter on
 * each, the token and how a wrong one is caught, and the words a DigitalOcean
 * failure turns into. Read off what the provider returns — no Terraform, no
 * network.
 */
import { describe, expect, test } from "bun:test";
import { digitalocean } from "../../src/cloud/providers/digitalocean.ts";
import { type Tf } from "../support/cloud-harness.ts";

const doc: Tf = digitalocean.document();
const droplet = doc.resource.digitalocean_droplet!.this!;
const firewall = doc.resource.digitalocean_firewall!.this! as {
  droplet_ids: string[];
  inbound_rule: Array<{ protocol: string; port_range: string; source_addresses: string[] }>;
  outbound_rule: Array<{ protocol: string; port_range?: string; destination_addresses: string[] }>;
};
const ALL = ["0.0.0.0/0", "::/0"];

describe("digitalocean: the document", () => {
  test("pins the plugin, reads the token from the environment, declares no variables of its own", () => {
    expect(doc.terraform.required_providers).toEqual({ digitalocean: { source: "digitalocean/digitalocean", version: "2.103.0" } });
    expect(doc.provider).toEqual({ digitalocean: {} });
    expect(doc.variable).toBeUndefined();
    expect(JSON.stringify(doc)).not.toContain("DIGITALOCEAN_TOKEN");
  });

  test("a wrong token fails at plan: the account is read before anything is made", () => {
    expect(doc.data).toEqual({ digitalocean_account: { this: {} } });
  });

  test("makes a Droplet, its key, its firewall and a reserved IP — nothing else", () => {
    expect(Object.keys(doc.resource).sort()).toEqual(["digitalocean_droplet", "digitalocean_firewall", "digitalocean_reserved_ip", "digitalocean_ssh_key"]);
  });

  test("the Droplet: Ubuntu 24.04, cloud-init as plain text, never rebuilt by a later edit", () => {
    expect(droplet).toMatchObject({
      name: "${var.name}",
      region: "${var.region}",
      size: "${var.instance_type}",
      image: "ubuntu-24-04-x64",
      ssh_keys: ["${digitalocean_ssh_key.this.fingerprint}"],
      user_data: "${var.user_data}",
    });
    expect((droplet.lifecycle as { ignore_changes: string[] }).ignore_changes.sort()).toEqual(["image", "ssh_keys", "user_data"]);
    // The disk comes with the size: there is nothing to read disk_gb into.
    expect(JSON.stringify(doc)).not.toContain("var.disk_gb");
  });

  test("the firewall: 22, 80 and 443 in from anywhere, everything out, attached to the Droplet", () => {
    expect(firewall.droplet_ids).toEqual(["${digitalocean_droplet.this.id}"]);
    expect(firewall.inbound_rule).toEqual(["22", "80", "443"].map((port) => ({ protocol: "tcp", port_range: port, source_addresses: ALL })));
    expect(firewall.outbound_rule.map((r) => r.protocol).sort()).toEqual(["icmp", "tcp", "udp"]);
    for (const rule of firewall.outbound_rule) expect(rule.destination_addresses).toEqual(ALL);
  });

  test("the address is the reserved IP, assigned to this Droplet in its region", () => {
    expect(doc.resource.digitalocean_reserved_ip!.this).toEqual({ region: "${digitalocean_droplet.this.region}", droplet_id: "${digitalocean_droplet.this.id}" });
    expect(doc.output).toEqual({
      ipv4: { value: "${digitalocean_reserved_ip.this.ip_address}" },
      server_id: { value: "${digitalocean_droplet.this.id}" },
    });
  });
});
