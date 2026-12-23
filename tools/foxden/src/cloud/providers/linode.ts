/**
 * Linode (Akamai Cloud): Linodes. A personal access token is the whole
 * sign-in, the prices are flat and capped per month, the public IPv4 comes
 * with the Linode for its whole life, and the disk comes with the plan (it
 * cannot be grown apart from it), so a bigger disk is a bigger Linode.
 *
 * Read from linode/linode v4.7.0's docs and schema, the public /v4/regions,
 * /v4/linode/types and /v4/regions/availability, and the pricing page, on
 * 2026-10-02. Cloud-init gets its user data from the Metadata service, which
 * every region below offers and linode/ubuntu24.04 supports. What a fresh
 * account trips on: a payment method (and sometimes a review) before any
 * Linode, a token without the Events scope (the plugin polls events to see a
 * create finish), small limits on a new account, and SMTP (25/465/587) blocked
 * by default: the suite sends mail over HTTP (Resend), so that costs nothing here.
 */
import { parseIni } from "../detect.ts";
import { type CloudProvider, type FoundAccount, pinned } from "./types.ts";

/** A sign-in saved for another Linode API (linode-cli's "custom API target", a profile's `api_url`): its token
 * is no use at api.linode.com, where foxden's Terraform goes. */
function elsewhere(host: string | undefined): boolean {
  return host !== undefined && host !== "" && !/^(https?:\/\/)?api\.linode\.com(\/|$)/i.test(host);
}

export const linode: CloudProvider = {
  id: "linode",
  name: "Linode (Akamai Cloud)",
  blurb: "one token to sign in, flat monthly prices, in twelve cities worldwide",
  needs: "a personal access token",
  signUpUrl: "https://login.linode.com/signup",
  terraform: { source: "linode/linode", version: "4.7.0" },
  // Each offers Metadata (no cloud-init without it) and every type below; us-west (Fremont) lacks g6-standard-16.
  regions: [
    { id: "us-east", label: "US East, Newark", continent: "north-america" },
    { id: "us-ord", label: "US Central, Chicago", continent: "north-america" },
    { id: "us-lax", label: "US West, Los Angeles", continent: "north-america" },
    { id: "ca-central", label: "Canada, Toronto", continent: "north-america" },
    { id: "gb-lon", label: "UK, London", continent: "europe" },
    { id: "eu-central", label: "Germany, Frankfurt", continent: "europe" },
    { id: "nl-ams", label: "Netherlands, Amsterdam", continent: "europe" },
    { id: "fr-par", label: "France, Paris", continent: "europe" },
    { id: "ap-south", label: "Singapore", continent: "asia" },
    { id: "ap-northeast", label: "Japan, Tokyo", continent: "asia" },
    { id: "ap-west", label: "India, Mumbai", continent: "asia" },
    { id: "ap-southeast", label: "Australia, Sydney", continent: "oceania" },
  ],
  // Shared CPU, the cheapest at every size; the same price in every region above.
  types: [
    { name: "g6-standard-2", vcpu: 2, ramGb: 4, cpu: "shared", includedDiskGb: 80, priceMonthlyUsd: 24 },
    { name: "g6-standard-4", vcpu: 4, ramGb: 8, cpu: "shared", includedDiskGb: 160, priceMonthlyUsd: 48 },
    { name: "g6-standard-6", vcpu: 6, ramGb: 16, cpu: "shared", includedDiskGb: 320, priceMonthlyUsd: 96 },
    { name: "g6-standard-8", vcpu: 8, ramGb: 32, cpu: "shared", includedDiskGb: 640, priceMonthlyUsd: 192 },
    { name: "g6-standard-16", vcpu: 16, ramGb: 64, cpu: "shared", includedDiskGb: 1280, priceMonthlyUsd: 384 },
  ],
  pricing: {
    asOf: "2026-10-02",
    diskPerGbMonthUsd: null,
    // The Linode's own public IPv4 is part of the plan.
    staticIpMonthlyUsd: 0,
    note: "billed hourly, never more than the monthly price shown",
  },
  minDiskGb: 0,
  account: {
    fields: [
      {
        env: "LINODE_TOKEN",
        label: "Personal access token",
        getUrl: "https://cloud.linode.com/profile/tokens",
        getHint: "Create a Personal Access Token",
        secret: true,
        ambientCovers: true,
        shape: /^[A-Za-z0-9]{64}$/,
        shapeHint: "a Linode personal access token is 64 letters and digits",
      },
    ],
    // The plugin's own config file ([default] token = ...); linode-cli's ~/.config/linode-cli is not read by it.
    ambient: [{ label: "a token in ~/.config/linode (read by Linode's Terraform plugin)", files: [".config/linode"] }],
    // linode-cli 5.69 (linodecli/configuration/helpers.py, config.py): its file is LINODE_CLI_CONFIG, else
    // ~/.linode-cli while that is still there, else $XDG_CONFIG_HOME/linode-cli or ~/.config/linode-cli: on every
    // system, ~ being USERPROFILE on Windows. One section per user with its `token` (and `region`), [DEFAULT] the
    // fallback for each and its `default-user` the one in use, unless LINODE_CLI_TOKEN is set. The plugin reads
    // neither, so those tokens are handed over as LINODE_TOKEN. What it does read (4.7.0, linodego 2.8.0) is
    // ~/.config/linode (Go's os.UserHomeDir), its `default` profile only, profile names folded to lower case.
    async detect(probe) {
      const found: FoundAccount[] = [];
      const home = probe.platform === "win32" ? probe.env.USERPROFILE || null : probe.home;
      const tilde = probe.platform === "win32" ? /^~(?=[\\/]|$)/ : /^~(?=\/|$)/;
      const shell = probe.env.LINODE_CLI_TOKEN ?? "";
      if (shell !== "" && !elsewhere(probe.env.LINODE_CLI_API_HOST)) {
        found.push({ name: "LINODE_CLI_TOKEN", label: "LINODE_CLI_TOKEN in this shell (linode-cli's)", active: true, ambient: false, values: { LINODE_TOKEN: shell } });
      }
      const custom = probe.env.LINODE_CLI_CONFIG ?? "";
      let cli: string | null = null;
      if (custom !== "") cli = home === null ? custom : custom.replace(tilde, () => home);
      else if (home !== null) {
        cli = (await probe.exists(`${home}/.linode-cli`)) ? `${home}/.linode-cli` : `${probe.env.XDG_CONFIG_HOME || `${home}/.config`}/linode-cli`;
      }
      const cliText = cli === null ? null : await probe.read(cli);
      if (cli !== null && cliText !== null) {
        const ini = parseIni(cliText);
        const defaults = ini.get("DEFAULT") ?? {};
        for (const [user, keys] of ini) {
          if (user === "" || user === "DEFAULT" || user === "custom_aliases") continue;
          const get = (key: string): string => keys[key] ?? defaults[key] ?? "";
          if (get("token") === "" || elsewhere(get("api_host"))) continue;
          found.push({
            name: user,
            label: `linode-cli user "${user}"`,
            where: probe.show(cli),
            active: shell === "" && user === defaults["default-user"],
            ambient: false,
            values: { LINODE_TOKEN: get("token") },
            ...(get("region") !== "" ? { region: get("region") } : {}),
          });
        }
      }
      const own = home === null ? null : `${home}/.config/linode`;
      const ownText = own === null ? null : await probe.read(own);
      if (own !== null && ownText !== null) {
        // Keys above any header are go-ini's DEFAULT section, which linodego also folds to "default".
        const profiles = new Map<string, Record<string, string>>();
        for (const [section, keys] of parseIni(ownText)) {
          const name = section === "" ? "default" : section.toLowerCase();
          profiles.set(name, { ...profiles.get(name), ...keys });
        }
        const base = profiles.get("default") ?? {};
        // The plugin puts LINODE_TOKEN before the file's token (framework_provider_config.go L331-332).
        const shellToken = (probe.env.LINODE_TOKEN ?? "") !== "";
        for (const [name, keys] of profiles) {
          // A profile without a token of its own signs in with the default's: the same account again. One for
          // another Linode API holds a token api.linode.com refuses (the default's api_url included: the SDKv2
          // half sends linode_instance there unless LINODE_URL is set, helper/config.go L87-116).
          if ((keys.token ?? "") === "" || elsewhere(keys.api_url ?? base.api_url)) continue;
          const label = `Terraform plugin profile "${name}"`;
          if (name === "default") {
            // The plugin signs in from it by itself, and it is the one in use when linode-cli has none: unless
            // LINODE_TOKEN is set, which wins: then it is handed over, so `--account default` meets that rival
            // and is refused, rather than renting through the shell's token under this profile's name.
            const values: Record<string, string> = shellToken ? { LINODE_TOKEN: keys.token! } : {};
            found.push({ name, label, where: probe.show(own), active: !found.some((a) => a.active), ambient: !shellToken, values });
          } else {
            found.push({ name, label, where: probe.show(own), active: false, ambient: false, values: { LINODE_TOKEN: keys.token! } });
          }
        }
      }
      return found;
    },
    steps: [
      "Sign up at https://login.linode.com/signup and confirm the email it sends.",
      "Add a card or PayPal when it asks. No Linode can be made before one is on the account, and a new account may be held for a short review (wait for its email).",
      "Open https://cloud.linode.com/profile/tokens and press Create a Personal Access Token.",
      "Set Label to foxden and Expiry to Never, or a date that outlasts the server (foxden needs the same token to delete it).",
      "In the table set the Select All row to No Access, then Linodes to Read/Write, Firewalls to Read/Write and Events to Read Only, and press Create Token.",
      "Copy the token from the pop-up (it is shown once) and paste it here.",
    ],
    permissions:
      "a personal access token with Linodes Read/Write, Firewalls Read/Write and Events Read Only (the plugin reads events to see a server finish), every other row No Access; a restricted user also needs the account grants to add Linodes and Firewalls",
    // The plugin's API endpoint override (blank means api.linode.com): one left in the shell would send a pasted token elsewhere.
    conflicts: ["LINODE_URL"],
  },
  prerequisites: [
    "a verified email and a payment method on the account; a new account can be held for review, and nothing is made until it clears",
    "room under the account's limits (a new account may need a support ticket before its first 32 GB or 64 GB Linode)",
    "Network Interface Type at https://cloud.linode.com/account/settings not set to Linode Interfaces Only (the default allows the interface foxden's server uses)",
  ],
  document: () => ({
    terraform: pinned("linode", linode.terraform),
    provider: { linode: {} },
    data: {
      // GET /profile needs no token scope, so any valid token reads it and a wrong one fails at `plan`:
      // before anything is created.
      linode_profile: { this: {} },
    },
    resource: {
      linode_firewall: {
        this: {
          // Firewall labels stop at 32 characters (and must be unique); server names stop at 28 (workspace.ts), so
          // the cut to 29, never ending in a hyphen, only guards against that rule widening.
          label: '${trimsuffix(substr(var.name, 0, 29), "-")}-fw',
          // Anything inbound not listed is dropped; outbound is open.
          inbound_policy: "DROP",
          outbound_policy: "ACCEPT",
          inbound: [
            ["ssh", "22"],
            ["http", "80"],
            ["https", "443"],
          ].map(([label, port]) => ({ label, action: "ACCEPT", protocol: "TCP", ports: port, ipv4: ["0.0.0.0/0"], ipv6: ["::/0"] })),
        },
      },
      linode_instance: {
        this: {
          label: "${var.name}",
          region: "${var.region}",
          type: "${var.instance_type}",
          image: "linode/ubuntu24.04",
          authorized_keys: ["${trimspace(var.ssh_public_key)}"],
          // A new account defaults to Linode Interfaces, where the instance's own firewall_id does not apply.
          interface_generation: "legacy_config",
          // Attached in the create call itself, so the box is never up without it.
          firewall_id: "${linode_firewall.this.id}",
          // The Metadata service takes user data base64-encoded.
          metadata: [{ user_data: "${base64encode(var.user_data)}" }],
          // All five are replace-on-change, and Cloud Manager offers an in-place interface upgrade: a later edit
          // must never rebuild the box and lose its data. A firewall replaced by hand is not re-attached by itself.
          lifecycle: { ignore_changes: ["image", "authorized_keys", "metadata", "interface_generation", "firewall_id"] },
        },
      },
    },
    output: {
      // Marked deprecated in 4.x but still filled: the public address alone, where `ipv4` gains a private one once enabled.
      ipv4: { value: "${linode_instance.this.ip_address}" },
      server_id: { value: "${linode_instance.this.id}" },
    },
  }),
  explain(output) {
    if (/Invalid Token/i.test(output)) {
      return "Linode refused the token: it is mistyped, expired or revoked. Make a new one at https://cloud.linode.com/profile/tokens.";
    }
    if (/not authorized to use this endpoint/i.test(output)) {
      return "The Linode token is missing a permission: it needs Linodes Read/Write, Firewalls Read/Write and Events Read Only. Make a new one at https://cloud.linode.com/profile/tokens.";
    }
    if (/account limit reached|limit on your account/i.test(output)) {
      return "A limit on this Linode account blocks this server (new accounts start small). Pick a smaller type, or open a ticket at https://cloud.linode.com/support/tickets naming the plan.";
    }
    return null;
  },
};
