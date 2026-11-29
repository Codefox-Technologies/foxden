/**
 * What the shared contract cannot say about AWS: which resources the box is
 * made of and the attributes that keep it safe (the firewall, IMDSv2 guarding
 * the host key in the user data, a disk sized from disk_gb, an address that
 * survives a stop, nothing a re-apply would rebuild), the two key fields, and
 * the words for the failures a fresh account actually meets. Fake keys are
 * assembled here so no key-shaped literal sits in any file.
 */
import { describe, expect, test } from "bun:test";
import { aws } from "../../src/cloud/providers/aws.ts";
import { type Tf } from "../support/cloud-harness.ts";

const doc: Tf = aws.document();
const instance = doc.resource.aws_instance!.this!;

/** A realistic-looking access key ID that is not one: 20 characters, AKIA first, assembled at run time. */
const FAKE_KEY_ID = ["AK", "IA", "FOXDENTESTKEY234"].join("");

describe("aws document", () => {
  test("a wrong key fails at plan: the caller-identity read, and no credential in the provider block", () => {
    expect(doc.data.aws_caller_identity).toEqual({ this: {} });
    expect(doc.provider.aws.region).toBe("${var.region}");
    for (const key of ["access_key", "secret_key", "token", "profile", "shared_credentials_files"]) {
      expect(doc.provider.aws[key]).toBeUndefined();
    }
    expect(JSON.stringify(doc)).not.toContain(FAKE_KEY_ID.slice(0, 4));
  });

  test("Ubuntu 24.04 amd64 from Canonical's own account", () => {
    const ami = doc.data.aws_ami!.ubuntu!;
    expect(ami.most_recent).toBe(true);
    expect(ami.owners).toEqual(["099720109477"]);
    const filters = ami.filter as { name: string; values: string[] }[];
    expect(filters).toContainEqual({ name: "name", values: ["ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-amd64-server-*"] });
    expect(filters).toContainEqual({ name: "architecture", values: ["x86_64"] });
    expect(instance.ami).toBe("${data.aws_ami.ubuntu.id}");
  });

  test("the default VPC, in a default subnet whose zone offers the type", () => {
    expect(doc.data.aws_vpc).toEqual({ default: { default: true } });
    expect(doc.resource.aws_default_vpc).toBeUndefined();
    const offerings = doc.data.aws_ec2_instance_type_offerings!.this!;
    expect(offerings.location_type).toBe("availability-zone");
    expect(offerings.filter).toEqual([{ name: "instance-type", values: ["${var.instance_type}"] }]);
    const filters = doc.data.aws_subnets!.default!.filter as { name: string; values: unknown }[];
    expect(filters).toContainEqual({ name: "vpc-id", values: ["${data.aws_vpc.default.id}"] });
    expect(filters).toContainEqual({ name: "default-for-az", values: ["true"] });
    expect(filters).toContainEqual({ name: "availability-zone", values: "${data.aws_ec2_instance_type_offerings.this.locations}" });
    expect(instance.subnet_id).toBe("${sort(data.aws_subnets.default.ids)[0]}");
  });

  test("the firewall: tcp 22, 80 and 443 in from anywhere, everything out", () => {
    const group = doc.resource.aws_security_group!.this!;
    expect(group.vpc_id).toBe("${data.aws_vpc.default.id}");
    // AWS refuses a group name starting "sg-", which a server name may.
    expect(String(group.name_prefix).replace("${var.name}", "sg-shop")).not.toMatch(/^sg-/);
    expect(group.ingress).toBeUndefined();
    expect(group.egress).toBeUndefined();
    const inbound = Object.values<Tf>(doc.resource.aws_vpc_security_group_ingress_rule!);
    expect(inbound.map((r) => r.from_port).sort((a, b) => Number(a) - Number(b))).toEqual([22, 80, 443]);
    for (const rule of inbound) {
      expect(rule).toMatchObject({ security_group_id: "${aws_security_group.this.id}", ip_protocol: "tcp", cidr_ipv4: "0.0.0.0/0" });
      expect(rule.to_port).toBe(rule.from_port);
    }
    const outbound = Object.values<Tf>(doc.resource.aws_vpc_security_group_egress_rule!);
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({ security_group_id: "${aws_security_group.this.id}", ip_protocol: "-1", cidr_ipv4: "0.0.0.0/0" });
    expect(outbound[0]!.from_port).toBeUndefined();
    expect(instance.vpc_security_group_ids).toEqual(["${aws_security_group.this.id}"]);
    // A new group has no egress until the rule exists; cloud-init needs it at first boot.
    expect(instance.depends_on).toEqual(["aws_vpc_security_group_egress_rule.all"]);
  });

  test("cloud-init goes in as plain user_data, behind IMDSv2 with one hop", () => {
    expect(instance.user_data).toBe("${var.user_data}");
    expect(instance.user_data_base64).toBeUndefined();
    expect(instance.user_data_replace_on_change).toBeUndefined();
    expect(instance.metadata_options).toEqual({ http_endpoint: "enabled", http_tokens: "required", http_put_response_hop_limit: 1 });
  });

  test("the operator's key as a key pair, the instance's type from the variable", () => {
    expect(doc.resource.aws_key_pair!.this).toEqual({ key_name_prefix: "${var.name}-", public_key: "${trimspace(var.ssh_public_key)}" });
    expect(instance.key_name).toBe("${aws_key_pair.this.key_name}");
    expect(instance.instance_type).toBe("${var.instance_type}");
    expect(instance.credit_specification).toEqual({ cpu_credits: "unlimited" });
  });

  test("a gp3 boot disk sized from disk_gb, encrypted, gone with the server", () => {
    expect(instance.root_block_device).toEqual({ volume_type: "gp3", volume_size: "${var.disk_gb}", encrypted: true, delete_on_termination: true });
    expect(aws.types.every((t) => t.includedDiskGb === null)).toBe(true);
    expect(aws.pricing.diskPerGbMonthUsd).toBeGreaterThan(0);
  });

  test("a stable IPv4 from an Elastic IP; the two outputs plain", () => {
    expect(doc.resource.aws_eip!.this).toMatchObject({ domain: "vpc", instance: "${aws_instance.this.id}" });
    expect(doc.output).toEqual({
      ipv4: { value: "${aws_eip.this.public_ip}" },
      server_id: { value: "${aws_instance.this.id}" },
    });
  });

  test("nothing a re-apply would replace the server for: image, user data, key, subnet", () => {
    const ignored = (instance.lifecycle as { ignore_changes: string[] }).ignore_changes;
    expect([...ignored].sort()).toEqual(["ami", "key_name", "subnet_id", "user_data"]);
  });
});
