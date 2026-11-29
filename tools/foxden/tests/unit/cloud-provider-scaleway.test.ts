/**
 * Scaleway, beyond the shared contract: the exact resources the document makes
 * and the attributes a first `apply` depends on, the account fields a person
 * pastes, and the words a Scaleway failure is turned into. Every value below
 * is fake; nothing here reaches Scaleway.
 */
import { describe, expect, test } from "bun:test";
import { fullDocument } from "../../src/cloud/create.ts";
import { scaleway } from "../../src/cloud/providers/scaleway.ts";
import { type Tf } from "../support/cloud-harness.ts";

const doc: Tf = scaleway.document();
const server = doc.resource.scaleway_instance_server!.this!;
const group = doc.resource.scaleway_instance_security_group!.this!;

function field(env: string) {
  const found = scaleway.account.fields.find((f) => f.env === env);
  if (found === undefined) throw new Error(`no field ${env}`);
  return found;
}

describe("scaleway: the document", () => {
  test("makes exactly a flexible IPv4, a security group and the server", () => {
    expect(Object.keys(doc.resource).sort()).toEqual([
      "scaleway_instance_ip",
      "scaleway_instance_security_group",
      "scaleway_instance_server",
    ]);
    expect(doc.terraform.required_providers).toEqual({ scaleway: { source: "scaleway/scaleway", version: "2.84.0" } });
  });

  test("the provider block names no credential: the key pair and Project come from the environment", () => {
    expect(doc.provider).toEqual({ scaleway: { zone: "${var.region}" } });
    const text = JSON.stringify(doc);
    expect(text).not.toMatch(/access_key|secret_key|SCW_/);
  });

  test("every zonal resource names its zone, so SCW_DEFAULT_ZONE in the shell cannot move it", () => {
    for (const type of ["scaleway_instance_ip", "scaleway_instance_security_group", "scaleway_instance_server"]) {
      expect(doc.resource[type]!.this!.zone).toBe("${var.region}");
    }
    expect(doc.data.scaleway_instance_servers!.this!.zone).toBe("${var.region}");
  });

  test("a wrong key fails at plan: an authenticated Instances read in this Project", () => {
    expect(Object.keys(doc.data)).toEqual(["scaleway_instance_servers"]);
    expect(doc.data.scaleway_instance_servers!.this).toEqual({ name: "${var.name}", zone: "${var.region}", project_id: "${var.project_id}" });
  });

  test("its one variable is the Project ID field's, optional for a scw CLI sign-in", () => {
    expect(doc.variable).toEqual({ project_id: { type: "string", default: null } });
    expect(field("SCW_DEFAULT_PROJECT_ID").tfVar).toBe("project_id");
    expect((fullDocument(scaleway) as Tf).variable.project_id).toEqual({ type: "string", default: null });
  });

  test("the security group lets in 22, 80 and 443 over IPv4 and IPv6, drops the rest, and lets everything out", () => {
    expect(group.inbound_default_policy).toBe("drop");
    expect(group.outbound_default_policy).toBe("accept");
    expect(group.stateful).toBe(true);
    expect(group.outbound_rule).toBeUndefined();
    const rules = group.inbound_rule as Tf[];
    expect(rules).toHaveLength(6);
    for (const port of [22, 80, 443]) {
      for (const range of ["0.0.0.0/0", "::/0"]) {
        expect(rules).toContainEqual({ action: "accept", protocol: "TCP", port, ip_range: range });
      }
    }
    expect(server.security_group_id).toBe("${scaleway_instance_security_group.this.id}");
  });

  test("cloud-init goes in user_data under the cloud-init key, as plain text", () => {
    expect(server.user_data).toEqual({ "cloud-init": "${var.user_data}" });
    expect(JSON.stringify(doc)).not.toMatch(/base64|gzip/);
  });

  test("Ubuntu 24.04 on a Block Storage boot disk sized from disk_gb, deleted with the server", () => {
    expect(server.image).toBe("ubuntu_noble");
    expect(server.type).toBe("${var.instance_type}");
    expect(server.root_volume).toEqual([{ volume_type: "sbs_volume", size_in_gb: "${var.disk_gb}", delete_on_termination: true }]);
  });

  test("no key goes into the Project: Scaleway would put it on root of every Instance there", () => {
    expect(JSON.stringify(doc)).not.toContain("ssh_key");
    expect(JSON.stringify(doc)).not.toContain("var.ssh_public_key");
    expect(server.depends_on).toBeUndefined();
    expect(scaleway.account.permissions).not.toContain("SSHKeys");
  });

  test("a re-apply never rebuilds or re-seeds the box: user data and image are ignored", () => {
    // `image` is replace-on-change; new user data would be pushed to the running server. The server has no
    // SSH-key attribute, and its other replace-on-change paths are constants here.
    expect(server.lifecycle).toEqual({ ignore_changes: ["user_data", "image"] });
  });

  test("a stable routed IPv4, reported as ipv4 beside the server's id", () => {
    expect(doc.resource.scaleway_instance_ip!.this).toEqual({ type: "routed_ipv4", zone: "${var.region}" });
    expect(server.ip_id).toBe("${scaleway_instance_ip.this.id}");
    expect(doc.output).toEqual({
      ipv4: { value: "${scaleway_instance_ip.this.address}" },
      server_id: { value: "${scaleway_instance_server.this.id}" },
    });
  });
});
