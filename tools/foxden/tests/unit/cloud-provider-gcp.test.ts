/**
 * What the shared contract (cloud-providers.test.ts) cannot say about Google
 * Cloud: the four resources and the read it makes, and the attributes on them
 * that a first `apply` — or a later one — would trip on: a network of its own
 * with 22, 80 and 443 open and outbound left to the implied allow-all, the
 * zone taken from a read that also checks the sign-in at `plan`, a boot disk
 * sized from disk_gb, an address made apart from the server, the three
 * attributes a re-apply must never touch, and no `google_project_service`.
 * Then the user data: foxden's cloud-init as one MIME part, untouched, and a
 * second that stops the guest agent replacing the host key foxden trusts.
 * Then the catalogue, the two account fields, the gcloud configurations and
 * sign-ins found on this machine, and the words for Google's errors. Read off
 * the document and a fake disk, no Terraform, no network.
 */
import { describe, expect, test } from "bun:test";
import { parse } from "yaml";
import { renderCloudInit } from "../../src/cloud/cloud-init.ts";
import { gcp } from "../../src/cloud/providers/gcp.ts";
import { type Tf } from "../support/cloud-harness.ts";

const doc: Tf = gcp.document();
const network = doc.resource.google_compute_network.this;
const firewall = doc.resource.google_compute_firewall.this;
const address = doc.resource.google_compute_address.this;
const server = doc.resource.google_compute_instance.this;
const [project, keyFile] = gcp.account.fields;

/** A MIME multipart message read the way Python's email parser reads it for cloud-init: the line break before a
 * boundary line belongs to the boundary, not to the part before it. */
function mimeParts(message: string): { headers: string; parts: Array<{ headers: string; body: string }>; closed: boolean } {
  const cut = message.indexOf("\n\n");
  const headers = message.slice(0, cut);
  const boundary = /boundary="([^"]+)"/.exec(headers)![1]!;
  const [preamble, ...segments] = `\n${message.slice(cut + 2)}`.split(`\n--${boundary}`);
  expect(preamble).toBe("");
  const last = segments.pop()!;
  const parts = segments.map((segment) => {
    const at = segment.indexOf("\n\n");
    return { headers: segment.slice(1, at), body: segment.slice(at + 2) };
  });
  return { headers, parts, closed: last === "--\n" };
}

// A cloud-init shaped exactly like foxden's, with an obviously fake key in it: armour lines built, not written.
const ARMOUR = "-".repeat(5);
const FAKE_HOST_KEY = {
  private: [`${ARMOUR}BEGIN OPENSSH PRIVATE KEY${ARMOUR}`, "Fake0nly".repeat(8), "Fake0nly".repeat(4), `${ARMOUR}END OPENSSH PRIVATE KEY${ARMOUR}`, ""].join("\n"),
  public: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFake0nlyFake0nlyFake0nlyFake0nlyFake0nly host key",
};
const CLOUD_INIT = renderCloudInit({ authorizedKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFake0nlyOperatorKeyFake0nlyFake0nly ada", hostKey: FAKE_HOST_KEY });
const USER_DATA = server.metadata["user-data"]!.replace("${var.user_data}", CLOUD_INIT);

describe("gcp: the document", () => {
  test("pins hashicorp/google 8.5.0, names the project and leaves the sign-in to the environment", () => {
    expect(doc.terraform.required_providers).toEqual({ google: { source: "hashicorp/google", version: "8.5.0" } });
    expect(doc.provider).toEqual({ google: { project: "${var.project_id}" } });
    expect(Object.keys(doc.variable)).toEqual(["project_id"]);
    expect(project!.tfVar).toBe("project_id");
  });

  test("makes a network, a firewall, an address and a server — and does not switch Compute Engine on", () => {
    expect(Object.keys(doc.resource).sort()).toEqual(["google_compute_address", "google_compute_firewall", "google_compute_instance", "google_compute_network"]);
    // Its Read calls Cloud Resource Manager on every refresh, which a new project does not have on: the destroy would fail.
    expect(JSON.stringify(doc)).not.toContain("google_project_service");
  });

  test("reads the region's zones at plan — the sign-in check — and puts the server in the first one up", () => {
    // Every Compute call needs the key, the project and the API; this one fails a wrong one before anything is made.
    expect(doc.data).toEqual({ google_compute_zones: { this: { region: "${var.region}", status: "UP" } } });
    expect(server.zone).toBe("${data.google_compute_zones.this.names[0]}");
  });

  test("firewall: 22, 80 and 443 in over tcp from anywhere, on a network of its own; outbound left to the implied allow-all", () => {
    expect(network).toEqual({ name: "${var.name}-net", auto_create_subnetworks: true });
    expect(firewall).toEqual({
      name: "${var.name}-fw",
      network: "${google_compute_network.this.self_link}",
      direction: "INGRESS",
      source_ranges: ["0.0.0.0/0"],
      allow: [{ protocol: "tcp", ports: ["22", "80", "443"] }],
    });
    // One EGRESS deny would cut the box off; there is no other rule at all.
    expect(Object.keys(doc.resource.google_compute_firewall)).toEqual(["this"]);
    expect(JSON.stringify(doc)).not.toMatch(/"deny"|EGRESS/);
    expect(server.network_interface[0]!.network).toBe("${google_compute_network.this.self_link}");
  });

  test("the server: Ubuntu 24.04 amd64, named, typed and placed from the variables, no Google service account", () => {
    expect(server.name).toBe("${var.name}");
    expect(server.machine_type).toBe("${var.instance_type}");
    expect(server.boot_disk.initialize_params).toEqual({ image: "ubuntu-os-cloud/ubuntu-2404-lts-amd64", size: "${var.disk_gb}", type: "pd-balanced" });
    // None attached: code on the box cannot act as the project, and the key needs no Service Account User.
    expect(server.service_account).toBeUndefined();
    expect(server.metadata_startup_script).toBeUndefined();
  });

  test("metadata: the user data, the login key for deploy, and OS Login off", () => {
    expect(Object.keys(server.metadata).sort()).toEqual(["enable-oslogin", "ssh-keys", "user-data"]);
    expect(server.metadata["ssh-keys"]).toBe("deploy:${trimspace(var.ssh_public_key)}");
    expect(server.metadata["enable-oslogin"]).toBe("FALSE");
    // Plain text: cloud-init decodes only when user-data-encoding says base64.
    expect(server.metadata["user-data-encoding"]).toBeUndefined();
  });

  test("never rebuilds the server: metadata, boot disk and zone are ignored after the first apply", () => {
    expect([...server.lifecycle.ignore_changes].sort()).toEqual(["boot_disk", "metadata", "zone"]);
  });

  test("the disk is sized apart from the type, from disk_gb, and billed by the GB", () => {
    for (const t of gcp.types) expect(t.includedDiskGb).toBeNull();
    expect(gcp.pricing.diskPerGbMonthUsd).toBe(0.1);
    expect(gcp.minDiskGb).toBe(10);
  });

  test("the IPv4 is an address of its own, the one foxden reads, billed by the hour", () => {
    expect(address).toEqual({ name: "${var.name}-ip", region: "${var.region}" });
    expect(server.network_interface).toEqual([
      { network: "${google_compute_network.this.self_link}", access_config: [{ nat_ip: "${google_compute_address.this.address}" }] },
    ]);
    expect(doc.output).toEqual({
      ipv4: { value: "${google_compute_address.this.address}" },
      server_id: { value: "${google_compute_instance.this.instance_id}" },
    });
    expect(gcp.pricing.staticIpMonthlyUsd).toBe(3.65);
  });
});

describe("gcp: the user data keeps foxden's host key", () => {
  const message = mimeParts(USER_DATA);

  test("is a MIME multipart cloud-init recognises: MIME-Version inside its first 4 KB", () => {
    expect(USER_DATA.slice(0, 4096).toLowerCase()).toContain("mime-version:");
    expect(message.headers).toMatch(/^Content-Type: multipart\/mixed; boundary="[^"]+"$/m);
    expect(message.parts.map((p) => p.headers)).toEqual([
      'Content-Type: text/cloud-config; charset="us-ascii"',
      'Content-Type: text/cloud-config; charset="us-ascii"',
    ]);
    expect(message.closed).toBe(true);
  });

  test("the first part is foxden's cloud-init, byte for byte", () => {
    expect(message.parts[0]!.body).toBe(CLOUD_INIT);
    // Every line of it is indented or a YAML key, so none can be taken for a boundary.
    for (const line of CLOUD_INIT.split("\n")) expect(line.startsWith("--")).toBe(false);
  });

  test("the second turns off the guest agent's first-boot keygen, in the file it reads last", () => {
    expect(parse(message.parts[1]!.body)).toEqual({
      merge_how: "dict(recurse_array,no_replace)+list(append)",
      write_files: [{ path: "/etc/default/instance_configs.cfg.template", append: true, content: "\n[InstanceSetup]\nset_host_keys = false\n" }],
    });
    // Both parts are cloud-config documents.
    for (const part of message.parts) expect(part.body.startsWith("#cloud-config\n")).toBe(true);
    expect(parse(message.parts[0]!.body).ssh_keys.ed25519_public).toBe(FAKE_HOST_KEY.public);
  });
});
