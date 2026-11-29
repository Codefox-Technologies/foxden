/**
 * What the shared contract (cloud-providers.test.ts) cannot say about Azure:
 * the nine resources and the read it makes, and the attributes on them that a
 * first `apply` — or a later one — would trip on: one inbound rule for 22, 80
 * and 443 on a security group bound to the NIC, a Standard static IPv4,
 * cloud-init base64 through custom_data, the boot disk sized from disk_gb, an
 * admin user Azure accepts that is not `deploy`, the three replace-on-change
 * attributes ignored, names that fit Azure's limits for every server name
 * foxden admits, and a credential checked at `plan`. Read off the document, no
 * Terraform, no network.
 */
import { describe, expect, test } from "bun:test";
import { azure } from "../../src/cloud/providers/azure.ts";
import { isServerName } from "../../src/cloud/workspace.ts";
import { type Tf } from "../support/cloud-harness.ts";

const doc: Tf = azure.document();
const res = doc.resource;
const vm = res.azurerm_linux_virtual_machine!.this!;
const rule = res.azurerm_network_security_rule!.ssh_web!;

/** The provider's own validator (validate/linux_admin_username.go, v5.8.0): names Azure refuses. */
const AZURE_RESERVED = [
  "administrator", "admin", "user", "user1", "test", "user2", "test1", "user3", "admin1", "1", "123", "a", "actuser",
  "adm", "admin2", "aspnet", "backup", "console", "david", "guest", "john", "owner", "root", "server", "sql", "support",
  "support_388945a0", "sys", "test2", "test3", "user4", "user5",
];

/** `"${var.name}-rg"` for a given name, as Terraform would render it. */
function rendered(template: unknown, name: string): string {
  return String(template).replace("${var.name}", name);
}

describe("azure: the document", () => {
  test("first boot points Ubuntu's agent at the ed25519 host key, so it stops waiting 30 minutes for an RSA one", () => {
    expect(azure.bootCommands).toEqual([
      ["sed", "-i", "s/Provisioning.SshHostKeyPairType=rsa/Provisioning.SshHostKeyPairType=ed25519/", "/etc/waagent.conf"],
      ["systemctl", "restart", "--no-block", "walinuxagent.service"],
    ]);
  });

  test("pins hashicorp/azurerm 5.8.0 and leaves every credential to the environment", () => {
    expect(doc.terraform.required_providers).toEqual({ azurerm: { source: "hashicorp/azurerm", version: "5.8.0" } });
    expect(doc.provider.azurerm.features).toEqual({});
    for (const key of ["subscription_id", "client_id", "client_secret", "tenant_id", "use_cli"]) {
      expect(doc.provider.azurerm[key]).toBeUndefined();
    }
    expect(doc.variable).toBeUndefined();
  });

  test("registers the two resource providers a fresh subscription lacks (azurerm 5 registers none)", () => {
    expect(doc.provider.azurerm.resource_providers_to_register).toEqual(["Microsoft.Compute", "Microsoft.Network"]);
    expect(doc.provider.azurerm.resource_provider_registrations).toBeUndefined();
  });

  test("makes one group's worth of resources, and reads the subscription at plan", () => {
    expect(Object.keys(res).sort()).toEqual([
      "azurerm_linux_virtual_machine",
      "azurerm_network_interface",
      "azurerm_network_interface_security_group_association",
      "azurerm_network_security_group",
      "azurerm_network_security_rule",
      "azurerm_public_ip",
      "azurerm_resource_group",
      "azurerm_subnet",
      "azurerm_virtual_network",
    ]);
    expect(doc.data).toEqual({ azurerm_subscription: { this: {} } });
    expect(res.azurerm_resource_group!.this).toEqual({ name: "${var.name}-rg", location: "${var.region}" });
  });

  test("firewall: 22, 80 and 443 in from anywhere, IPv4 and IPv6; everything out", () => {
    expect(Object.keys(res.azurerm_network_security_rule!)).toEqual(["ssh_web"]);
    expect(rule).toMatchObject({
      network_security_group_name: "${azurerm_network_security_group.this.name}",
      direction: "Inbound",
      access: "Allow",
      protocol: "Tcp",
      source_port_range: "*",
      source_address_prefix: "*",
      destination_address_prefix: "*",
    });
    expect(rule.destination_port_ranges).toEqual(["22", "80", "443"]);
    expect(rule.priority).toBeGreaterThanOrEqual(100);
    expect(rule.priority).toBeLessThanOrEqual(4096);
    // No inline rules and no outbound rule: Azure's defaults (AllowInternetOutBound) let everything out.
    expect(res.azurerm_network_security_group!.this!.security_rule).toBeUndefined();
    expect(JSON.stringify(doc)).not.toContain("Outbound");
    expect(JSON.stringify(doc)).not.toContain("Deny");
  });

  test("the security group is bound to the NIC, and the NIC carries the static address", () => {
    expect(res.azurerm_network_interface_security_group_association!.this).toEqual({
      network_interface_id: "${azurerm_network_interface.this.id}",
      network_security_group_id: "${azurerm_network_security_group.this.id}",
    });
    expect(res.azurerm_network_interface!.this!.ip_configuration).toEqual([
      {
        name: "primary",
        subnet_id: "${azurerm_subnet.this.id}",
        private_ip_address_allocation: "Dynamic",
        public_ip_address_id: "${azurerm_public_ip.this.id}",
      },
    ]);
    expect(vm.network_interface_ids).toEqual(["${azurerm_network_interface.this.id}"]);
  });

  test("a Standard, Static IPv4 — the address outlives stops and resizes", () => {
    expect(res.azurerm_public_ip!.this).toMatchObject({ sku: "Standard", allocation_method: "Static", ip_version: "IPv4" });
  });

  test("the VM: Ubuntu 24.04, the operator's key, cloud-init base64 through custom_data, no password", () => {
    expect(vm.name).toBe("${var.name}");
    expect(vm.location).toBe("${azurerm_resource_group.this.location}");
    expect(vm.size).toBe("${var.instance_type}");
    expect(vm.source_image_reference).toEqual({ publisher: "Canonical", offer: "ubuntu-24_04-lts", sku: "server", version: "latest" });
    expect(vm.custom_data).toBe("${base64encode(var.user_data)}");
    expect(vm.user_data).toBeUndefined();
    expect(vm.disable_password_authentication).toBe(true);
    expect(vm.admin_password).toBeUndefined();
    expect(vm.admin_ssh_key).toEqual([{ username: vm.admin_username as string, public_key: "${trimspace(var.ssh_public_key)}" }]);
  });

  test("the admin user is not deploy (cloud-init makes that one) and is a name Azure accepts", () => {
    const admin = vm.admin_username as string;
    expect(admin).not.toBe("deploy");
    expect(AZURE_RESERVED).not.toContain(admin);
    expect(admin).toMatch(/^[a-z_][a-z0-9_-]{0,31}$/);
  });

  test("the boot disk is sized from disk_gb, on Standard SSD, never below the image's 30 GB", () => {
    expect(vm.os_disk).toEqual({ caching: "ReadWrite", storage_account_type: "StandardSSD_LRS", disk_size_gb: "${var.disk_gb}" });
    expect(azure.types.every((t) => t.includedDiskGb === null)).toBe(true);
    expect(azure.minDiskGb).toBe(30);
    expect(azure.pricing.diskPerGbMonthUsd).toBe(0.075);
    expect(azure.pricing.staticIpMonthlyUsd).toBe(3.65);
  });

  test("a re-apply never rebuilds the box: every replace-on-change attribute that could move is ignored", () => {
    expect([...vm.lifecycle.ignore_changes].sort()).toEqual(["admin_ssh_key", "custom_data", "source_image_reference"]);
    // What else reads a variable either moves only with the name or region (a resume refuses both) or changes in place.
    const fromVariables = Object.entries(vm)
      .filter(([key, value]) => key !== "lifecycle" && /\bvar\./.test(JSON.stringify(value)))
      .map(([key]) => key)
      .sort();
    expect(fromVariables).toEqual(["admin_ssh_key", "custom_data", "name", "os_disk", "size"]);
  });

  test("answers with the static IPv4 and the VM's id, plain", () => {
    expect(doc.output).toEqual({
      ipv4: { value: "${azurerm_public_ip.this.ip_address}" },
      server_id: { value: "${azurerm_linux_virtual_machine.this.id}" },
    });
  });

  test("every name fits Azure's limits for every server name foxden admits", () => {
    const limits: Array<[unknown, number]> = [
      [res.azurerm_resource_group!.this!.name, 90],
      [res.azurerm_virtual_network!.this!.name, 64],
      [res.azurerm_subnet!.this!.name, 80],
      [res.azurerm_public_ip!.this!.name, 80],
      [res.azurerm_network_security_group!.this!.name, 80],
      [res.azurerm_network_interface!.this!.name, 80],
      // The VM's name is its hostname too (no computer_name): 64 at most for Linux.
      [vm.name, 64],
    ];
    expect(vm.computer_name).toBeUndefined();
    const longest = `a${"b".repeat(26)}c`;
    for (const name of ["box", "my-server", longest]) {
      expect(isServerName(name)).toBe(true);
      for (const [template, max] of limits) {
        const value = rendered(template, name);
        expect(value.length).toBeLessThanOrEqual(max);
        expect(value).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
      }
    }
  });
});
