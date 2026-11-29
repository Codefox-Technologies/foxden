/**
 * What the shared contract cannot see about Oracle Cloud, read off what the
 * provider returns — no Terraform, no network: the network it builds around the
 * server and the firewall it opens, how a type's name becomes a flexible shape,
 * the replacements a re-apply must never make, the API-key sign-in it leaves to
 * Oracle's own environment and ~/.oci/config, the profiles the oci CLI already
 * signed in to, and the words for what goes wrong.
 */
import { describe, expect, test } from "bun:test";
import { oracle } from "../../src/cloud/providers/oracle.ts";
import { cloud, type Tf } from "../support/cloud-harness.ts";

const ANY_IPV4 = "0.0.0.0/0";

const doc: Tf = oracle.document();
const resource = (type: string): Tf => doc.resource[type]!.this!;
const instance = resource("oci_core_instance");
const securityList = resource("oci_core_security_list");
const images = doc.data.oci_core_images!.ubuntu!;

describe("oracle: the document", () => {
  test("one network, one firewall and one server — and two reads before any of it", () => {
    expect(Object.keys(doc.resource).sort()).toEqual([
      "oci_core_instance",
      "oci_core_internet_gateway",
      "oci_core_route_table",
      "oci_core_security_list",
      "oci_core_subnet",
      "oci_core_vcn",
    ]);
    expect(Object.keys(doc.data).sort()).toEqual(["oci_core_images", "oci_identity_availability_domains"]);
  });

  test("the credential check is a signed read the plan must make, and the server's domain comes from it", () => {
    expect(doc.data.oci_identity_availability_domains!.this).toEqual({ compartment_id: "${var.compartment_id}" });
    expect(instance.availability_domain).toBe("${data.oci_identity_availability_domains.this.availability_domains[0].name}");
  });

  test("the provider block names the region and nothing that signs in", () => {
    expect(doc.provider).toEqual({ oci: { region: "${var.region}" } });
    const text = JSON.stringify(doc);
    for (const key of ["tenancy_ocid", "user_ocid", "fingerprint", "private_key", "config_file_profile", "auth"]) {
      expect(text).not.toContain(`"${key}"`);
    }
  });

  test("declares only the compartment, which an account field supplies", () => {
    expect(Object.keys(doc.variable)).toEqual(["compartment_id"]);
    const field = oracle.account.fields.find((f) => f.tfVar === "compartment_id");
    expect(field?.env).toBe("OCI_COMPARTMENT_OCID");
    expect(field?.secret).toBe(false);
  });

  test("firewall: TCP 22, 80 and 443 in from anywhere, path-MTU ICMP, and everything out", () => {
    const tcp = securityList.ingress_security_rules.filter((r: Tf) => r.protocol === "6");
    expect(tcp.map((r: Tf) => [r.tcp_options!.min, r.tcp_options!.max])).toEqual([
      [22, 22],
      [80, 80],
      [443, 443],
    ]);
    for (const rule of tcp) {
      expect(rule.source).toBe(ANY_IPV4);
      expect(rule.source_type).toBe("CIDR_BLOCK");
      expect(rule.stateless).toBe(false);
    }
    // The one other way in: "fragmentation needed", which Oracle's own default list allows.
    const rest = securityList.ingress_security_rules.filter((r: Tf) => r.protocol !== "6");
    expect(rest).toEqual([{ protocol: "1", source: ANY_IPV4, source_type: "CIDR_BLOCK", stateless: false, icmp_options: { type: 3, code: 4 } }]);
    expect(securityList.egress_security_rules).toEqual([{ protocol: "all", destination: ANY_IPV4, destination_type: "CIDR_BLOCK", stateless: false }]);
  });

  test("the subnet is public, routed out through the gateway and guarded by that list", () => {
    expect(resource("oci_core_internet_gateway").enabled).toBe(true);
    expect(resource("oci_core_route_table").route_rules).toEqual([
      { destination: ANY_IPV4, destination_type: "CIDR_BLOCK", network_entity_id: "${oci_core_internet_gateway.this.id}" },
    ]);
    const subnet = resource("oci_core_subnet");
    expect(subnet.route_table_id).toBe("${oci_core_route_table.this.id}");
    expect(subnet.security_list_ids).toEqual(["${oci_core_security_list.this.id}"]);
    expect(subnet.prohibit_public_ip_on_vnic).toBe(false);
    expect(instance.create_vnic_details).toEqual({ subnet_id: "${oci_core_subnet.this.id}", assign_public_ip: "true" });
  });

  test("the server gets its cloud-init as base64, its key, and a boot disk of disk_gb", () => {
    expect(instance.metadata.user_data).toBe("${base64encode(var.user_data)}");
    expect(instance.metadata.ssh_authorized_keys).toBe("${trimspace(var.ssh_public_key)}");
    expect(instance.source_details).toEqual({
      source_type: "image",
      source_id: "${data.oci_core_images.ubuntu.images[0].id}",
      boot_volume_size_in_gbs: "${var.disk_gb}",
    });
    expect(instance.preserve_boot_volume).toBe(false);
  });

  test("a re-apply never rebuilds it: cloud-init, the key, the image and the domain are ignored once made", () => {
    expect([...instance.lifecycle.ignore_changes].sort()).toEqual(["availability_domain", "metadata", "source_details"]);
  });

  test("first boot opens 80 and 443 in the image's own iptables, ahead of its REJECT, and saves them", () => {
    // Oracle's Ubuntu ends INPUT in a REJECT for all but tcp/22; the security list alone would leave the web closed.
    expect(oracle.bootCommands).toEqual([
      ["iptables", "-I", "INPUT", "-p", "tcp", "--dport", "80", "-j", "ACCEPT"],
      ["iptables", "-I", "INPUT", "-p", "tcp", "--dport", "443", "-j", "ACCEPT"],
      ["netfilter-persistent", "save"],
    ]);
  });

  test("the address foxden reads is the server's own, as a plain string", () => {
    expect(doc.output).toEqual({
      ipv4: { value: "${oci_core_instance.this.public_ip}" },
      server_id: { value: "${oci_core_instance.this.id}" },
    });
  });

  test("the image is the newest full x86 Ubuntu 24.04 for the server's shape", () => {
    expect(images.compartment_id).toBe("${var.compartment_id}");
    expect(images.operating_system).toBe("Canonical Ubuntu");
    expect(images.operating_system_version).toBe("24.04");
    expect(images.shape).toBe(instance.shape);
    expect(instance.shape).toBe("VM.Standard.E4.Flex");
    expect([images.state, images.sort_by, images.sort_order]).toEqual(["AVAILABLE", "TIMECREATED", "DESC"]);
    expect(images.filter).toHaveLength(1);
    const filter = images.filter[0]!;
    expect([filter.name, filter.regex]).toEqual(["display_name", true]);
    const pattern = new RegExp(filter.values[0]!);
    expect(pattern.test("Canonical-Ubuntu-24.04-2026.09.18-0")).toBe(true);
    for (const other of [
      "Canonical-Ubuntu-24.04-Minimal-2026.09.18-0",
      "Canonical-Ubuntu-24.04-aarch64-2026.09.18-0",
      "Canonical-Ubuntu-24.04-Minimal-aarch64-2026.09.18-0",
      "Canonical-Ubuntu-22.04-2026.09.18-0",
    ]) {
      expect(pattern.test(other)).toBe(false);
    }
  });
});
