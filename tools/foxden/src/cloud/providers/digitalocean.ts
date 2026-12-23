/**
 * DigitalOcean: Droplets. A token is the whole sign-in, the prices are flat
 * and capped per month, and the disk comes with the size (it cannot be chosen
 * apart from it), so a bigger disk is a bigger Droplet.
 *
 * Read from digitalocean/digitalocean v2.103.0's docs and schema, and the
 * pricing page, on 2026-10-02. What a fresh account trips on: a payment method
 * must be on the team before any Droplet, a token from the wrong team, and
 * SMTP (25/465/587) blocked on every Droplet: the suite sends mail over HTTP
 * (Resend), so that costs nothing here.
 */
import { parse } from "yaml";
import { type CloudProvider, type FoundAccount, pinned } from "./types.ts";

const ALL = ["0.0.0.0/0", "::/0"];

export const digitalocean: CloudProvider = {
  id: "digitalocean",
  name: "DigitalOcean",
  blurb: "simple sign-up and flat monthly prices, in nine cities worldwide",
  needs: "an API token",
  signUpUrl: "https://cloud.digitalocean.com/registrations/new",
  terraform: { source: "digitalocean/digitalocean", version: "2.103.0" },
  regions: [
    { id: "nyc3", label: "US East, New York", continent: "north-america" },
    { id: "sfo3", label: "US West, San Francisco", continent: "north-america" },
    { id: "tor1", label: "Canada, Toronto", continent: "north-america" },
    { id: "lon1", label: "UK, London", continent: "europe" },
    { id: "ams3", label: "Netherlands, Amsterdam", continent: "europe" },
    { id: "fra1", label: "Germany, Frankfurt", continent: "europe" },
    { id: "sgp1", label: "Singapore", continent: "asia" },
    { id: "blr1", label: "India, Bangalore", continent: "asia" },
    { id: "syd1", label: "Australia, Sydney", continent: "oceania" },
  ],
  // Basic (shared vCPU) first; General Purpose only where Basic stops.
  types: [
    { name: "s-2vcpu-4gb", vcpu: 2, ramGb: 4, cpu: "shared", includedDiskGb: 80, priceMonthlyUsd: 24 },
    { name: "s-2vcpu-8gb-amd", vcpu: 2, ramGb: 8, cpu: "shared", includedDiskGb: 100, priceMonthlyUsd: 42 },
    { name: "s-4vcpu-8gb", vcpu: 4, ramGb: 8, cpu: "shared", includedDiskGb: 160, priceMonthlyUsd: 48 },
    { name: "s-4vcpu-16gb-amd", vcpu: 4, ramGb: 16, cpu: "shared", includedDiskGb: 200, priceMonthlyUsd: 84 },
    { name: "s-8vcpu-16gb", vcpu: 8, ramGb: 16, cpu: "shared", includedDiskGb: 320, priceMonthlyUsd: 96 },
    { name: "s-8vcpu-32gb-amd", vcpu: 8, ramGb: 32, cpu: "shared", includedDiskGb: 400, priceMonthlyUsd: 168 },
    { name: "g-16vcpu-64gb", vcpu: 16, ramGb: 64, cpu: "dedicated", includedDiskGb: 200, priceMonthlyUsd: 504 },
  ],
  pricing: {
    asOf: "2026-10-02",
    diskPerGbMonthUsd: null,
    // A reserved IP is free while it is assigned to a Droplet.
    staticIpMonthlyUsd: 0,
  },
  minDiskGb: 0,
  account: {
    fields: [
      {
        env: "DIGITALOCEAN_TOKEN",
        label: "API token",
        getUrl: "https://cloud.digitalocean.com/account/api/tokens",
        getHint: "Generate New Token",
        secret: true,
        ambientCovers: true,
        // dop_v1_ since 2021; a token made before then is 64 hex characters, and still works.
        shape: /^(dop_v1_[A-Za-z0-9]{20,}|[a-f0-9]{64})$/,
        shapeHint: "a DigitalOcean token starts with dop_v1_",
      },
    ],
    // doctl's own variable; the provider reads it when DIGITALOCEAN_TOKEN is unset.
    ambient: [{ label: "DIGITALOCEAN_ACCESS_TOKEN in this shell (doctl's)", env: ["DIGITALOCEAN_ACCESS_TOKEN"] }],
    // doctl (doctl 1.x, commands/doit.go and commands/command_config.go): its config is --config or
    // DIGITALOCEAN_CONFIG, else config.yaml in Go's user config dir; the context is DIGITALOCEAN_CONTEXT, else
    // the file's `context`, else "default": whose token is `access-token`, every other's `auth-contexts.<name>`.
    // The plugin never reads that file, so the token is handed over as DIGITALOCEAN_TOKEN.
    async detect(probe) {
      const found: FoundAccount[] = [];
      const shell = (probe.env.DIGITALOCEAN_ACCESS_TOKEN ?? "") !== "";
      if (shell) found.push({ name: "DIGITALOCEAN_ACCESS_TOKEN", label: "DIGITALOCEAN_ACCESS_TOKEN in this shell (doctl's)", active: true, ambient: true, values: {} });
      const path = probe.env.DIGITALOCEAN_CONFIG || (probe.configDir === null ? null : `${probe.configDir}/doctl/config.yaml`);
      const text = path ? await probe.read(path) : null;
      if (!path || text === null) return found;
      let config: unknown;
      try {
        // Errors only: a warning goes to the console quoting its line, and the line may hold the token.
        config = parse(text, { logLevel: "error" });
      } catch {
        return found;
      }
      if (config === null || typeof config !== "object") return found;
      const c = config as Record<string, unknown>;
      // Viper folds keys to lower case, and doctl lower-cases the context it is given.
      const current = (probe.env.DIGITALOCEAN_CONTEXT || (typeof c.context === "string" ? c.context : "") || "default").toLowerCase();
      const contexts: Array<[string, unknown]> = [["default", c["access-token"]]];
      const named = c["auth-contexts"];
      if (named !== null && typeof named === "object") {
        for (const [name, token] of Object.entries(named)) if (name.toLowerCase() !== "default") contexts.push([name.toLowerCase(), token]);
      }
      for (const [name, token] of contexts) {
        if (typeof token !== "string" || token === "") continue;
        found.push({
          name,
          label: `doctl context "${name}"`,
          where: probe.show(path),
          active: !shell && name === current,
          ambient: false,
          values: { DIGITALOCEAN_TOKEN: token },
        });
      }
      return found;
    },
    steps: [
      "Sign up at https://cloud.digitalocean.com/registrations/new and confirm the email it sends.",
      "Add a card or PayPal at https://cloud.digitalocean.com/account/billing; no server can be made before one is on the account.",
      "Open https://cloud.digitalocean.com/account/api/tokens and press Generate New Token.",
      "Name it foxden, pick an expiry that outlasts the server (foxden needs the same token to delete it), choose Full Access, press Generate Token.",
      "Copy the value that starts with dop_v1_ (it is shown once) and paste it here.",
    ],
    permissions:
      "Full Access; or Custom Scopes with account:read, droplet create/read/update/delete, ssh_key create/read/delete, firewall create/read/update/delete, reserved_ip create/read/update/delete, and the scopes those require (regions, sizes, actions, image, snapshot, vpc, project read)",
    conflicts: ["DIGITALOCEAN_ACCESS_TOKEN"],
  },
  prerequisites: [
    "a verified email and a payment method on the team that will pay for the server",
    "a free Droplet slot and a free reserved IP (new accounts start with small limits)",
  ],
  document: () => ({
    terraform: pinned("digitalocean", digitalocean.terraform),
    provider: { digitalocean: {} },
    data: {
      // A read the plan must make, so a wrong token fails at `plan`: before anything is created.
      digitalocean_account: { this: {} },
    },
    resource: {
      digitalocean_ssh_key: { this: { name: "${var.name}", public_key: "${trimspace(var.ssh_public_key)}" } },
      digitalocean_droplet: {
        this: {
          name: "${var.name}",
          region: "${var.region}",
          size: "${var.instance_type}",
          image: "ubuntu-24-04-x64",
          ssh_keys: ["${digitalocean_ssh_key.this.fingerprint}"],
          user_data: "${var.user_data}",
          // All three are replace-on-change: a later edit must never rebuild the box and lose its data.
          lifecycle: { ignore_changes: ["user_data", "ssh_keys", "image"] },
        },
      },
      digitalocean_firewall: {
        this: {
          name: "${var.name}-fw",
          droplet_ids: ["${digitalocean_droplet.this.id}"],
          inbound_rule: ["22", "80", "443"].map((port) => ({ protocol: "tcp", port_range: port, source_addresses: ALL })),
          // A cloud firewall denies everything not listed, outbound too.
          outbound_rule: [
            { protocol: "tcp", port_range: "1-65535", destination_addresses: ALL },
            { protocol: "udp", port_range: "1-65535", destination_addresses: ALL },
            { protocol: "icmp", destination_addresses: ALL },
          ],
        },
      },
      digitalocean_reserved_ip: {
        this: { region: "${digitalocean_droplet.this.region}", droplet_id: "${digitalocean_droplet.this.id}" },
      },
    },
    output: {
      ipv4: { value: "${digitalocean_reserved_ip.this.ip_address}" },
      server_id: { value: "${digitalocean_droplet.this.id}" },
    },
  }),
  explain(output) {
    if (/droplet limit|exceed.*droplet/i.test(output)) {
      return "DigitalOcean's limit on Droplets for this account is reached; raise it under Settings, Team, Droplet limit, or delete an unused Droplet.";
    }
    if (/reserved.?ip.*limit|floating.?ip.*limit/i.test(output)) {
      return "DigitalOcean's limit on reserved IPs for this account is reached (3 by default); release an unused one under Networking, Reserved IPs.";
    }
    return null;
  },
};
