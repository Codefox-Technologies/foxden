/**
 * Scaleway: Instances, in Europe only (Paris, Amsterdam, Warsaw). Every zone
 * is a separate place to rent from, so a "region" here is a zone (`fr-par-2`).
 * The sizes listed have no local disk: the boot disk is a Block Storage volume
 * sized apart from the server, and the address is a flexible IPv4 billed apart.
 *
 * Read from scaleway/scaleway v2.84.0's docs and source, the Instances public
 * product, availability and marketplace APIs, and the public price catalogue,
 * on 2026-10-02. What a fresh account trips on: no server at all before a card
 * is on the Organization, every size above PLAY2-MICRO closed until identity is
 * verified, a size out of stock in one zone (another zone sells it at the same
 * price), and SMTP (25/465/587) blocked until identity is verified: the suite
 * sends mail over HTTP (Resend), so that costs nothing here.
 */
import { parse, type DocumentOptions, type ParseOptions, type SchemaOptions, type ToJSOptions } from "yaml";
import { type CloudProvider, type DetectProbe, type FoundAccount, pinned } from "./types.ts";

const ALL = ["0.0.0.0/0", "::/0"];
// scaleway-sdk-go's own checks (validation/is.go): a client with a key out of these shapes is refused.
const ACCESS_KEY = /^SCW[A-Z0-9]{17}$/;
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
// ...and the rest of a profile's, where it names one (scw/client_option.go validate): an API URL may not be
// empty, and neither URL may end in a slash.
const SHAPES: ReadonlyArray<[string, RegExp]> = [
  ["default_organization_id", UUID],
  ["default_project_id", UUID],
  ["default_region", /^[a-z]{2}-[a-z]{3,7}$/],
  ["default_zone", /^[a-z]{2}-[a-z]{3,7}-[0-9]{1,2}$/],
  ["api_url", /[^/]$/],
  ["s3_endpoint", /^$|[^/]$/],
];

// The file as the SDK's yaml.v2 (2.4.0) reads it into its Config struct: a plain value is its own text (a
// profile named 007 is "007", not 7), a plain ~, null or nothing is null, `<<` merges, a repeated key's later
// value wins: and one value of the wrong type (a list for a key, a word for a flag) refuses the whole file.
const GO_YAML: ParseOptions & DocumentOptions & SchemaOptions & ToJSOptions = {
  schema: "failsafe",
  merge: true,
  uniqueKeys: false,
  logLevel: "error",
  customTags: [{ tag: "tag:yaml.org,2002:null", default: true, test: /^(?:~|null|Null|NULL)?$/, resolve: () => null }],
};
const TEXT = ["access_key", "secret_key", "api_url", "s3_endpoint", "default_organization_id", "default_project_id", "default_region", "default_zone", "user_agent"];
const FLAGS = ["s3_use_path_style", "insecure", "send_telemetry"];
// yaml.v2's plain booleans (resolve.go). A quoted one is a string it will not put in a flag; the parse here
// cannot tell the two apart, so that one is let through.
const FLAG = /^(?:y|Y|yes|Yes|YES|true|True|TRUE|on|On|ON|n|N|no|No|NO|false|False|FALSE|off|Off|OFF)$/;

function decodes(p: Record<string, unknown>): boolean {
  const fits = (key: string, flag: boolean) => {
    const v = p[key];
    return v === undefined || v === null || (typeof v === "string" && (!flag || FLAG.test(v)));
  };
  return TEXT.every((k) => fits(k, false)) && FLAGS.every((k) => fits(k, true));
}

/** scw's config file, where scaleway-sdk-go's GetConfigPath puts it (scw/path.go): $SCW_CONFIG_PATH, else
 * $XDG_CONFIG_HOME/scw/config.yaml (on every system), else .config/scw/config.yaml under Go's home: $HOME,
 * or %USERPROFILE% on Windows. Null when there is none, or it is relative: the plugin would read it from
 * wherever Terraform runs, not from here. */
function scwConfigPath(probe: DetectProbe): string | null {
  const windows = probe.platform === "win32";
  const home = (windows ? probe.env.USERPROFILE : probe.env.HOME) || "";
  const dir = probe.env.XDG_CONFIG_HOME || (home === "" ? "" : `${home}/.config`);
  const path = probe.env.SCW_CONFIG_PATH || (dir === "" ? "" : `${dir}/scw/config.yaml`);
  const slashed = windows ? path.replace(/\\/g, "/") : path;
  return /^(\/|[A-Za-z]:\/)/.test(slashed) ? slashed : null;
}

function isMap(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export const scaleway: CloudProvider = {
  id: "scaleway",
  name: "Scaleway",
  blurb: "Europe only (Paris, Amsterdam, Warsaw), billed by the hour in euros",
  needs: "an API key (access key and secret key) and a Project ID",
  signUpUrl: "https://account.scaleway.com/register?service=console",
  terraform: { source: "scaleway/scaleway", version: "2.84.0" },
  // Zones, not regions: each is its own stock. The first is the wizard's default, so it is one that had every
  // size below in stock on 2026-10-02 (the availability API): nl-ams-2 and -3, and the three Warsaw zones did;
  // fr-par-2 was short of both POP2-HC sizes and fr-par-1 of PLAY2-MICRO and POP2-HC-12C-24G. fr-par-3 is left
  // out: 1.5x the price and no PLAY2.
  regions: [
    { id: "nl-ams-2", label: "Netherlands, Amsterdam (zone 2)", continent: "europe" },
    { id: "nl-ams-3", label: "Netherlands, Amsterdam (zone 3)", continent: "europe" },
    { id: "nl-ams-1", label: "Netherlands, Amsterdam (zone 1)", continent: "europe" },
    { id: "fr-par-2", label: "France, Paris (zone 2)", continent: "europe" },
    { id: "fr-par-1", label: "France, Paris (zone 1)", continent: "europe" },
    { id: "pl-waw-1", label: "Poland, Warsaw (zone 1)", continent: "europe" },
    { id: "pl-waw-2", label: "Poland, Warsaw (zone 2)", continent: "europe" },
    { id: "pl-waw-3", label: "Poland, Warsaw (zone 3)", continent: "europe" },
  ],
  // Shared vCPU (PLAY2, PRO2), and dedicated POP2-HC where it is the cheapest seat for 6 or 12 vCPU.
  // EUR hourly x 730, converted at 1.1225; the same in every zone above.
  types: [
    { name: "PLAY2-NANO", vcpu: 2, ramGb: 4, cpu: "shared", includedDiskGb: null, priceMonthlyUsd: 22.57 },
    { name: "PLAY2-MICRO", vcpu: 4, ramGb: 8, cpu: "shared", includedDiskGb: null, priceMonthlyUsd: 45.13 },
    { name: "PRO2-XS", vcpu: 4, ramGb: 16, cpu: "shared", includedDiskGb: null, priceMonthlyUsd: 91.94 },
    { name: "POP2-HC-6C-12G", vcpu: 6, ramGb: 12, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 130.78 },
    { name: "PRO2-S", vcpu: 8, ramGb: 32, cpu: "shared", includedDiskGb: null, priceMonthlyUsd: 183.04 },
    { name: "POP2-HC-12C-24G", vcpu: 12, ramGb: 24, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 261.56 },
    { name: "PRO2-M", vcpu: 16, ramGb: 64, cpu: "shared", includedDiskGb: null, priceMonthlyUsd: 366.09 },
  ],
  pricing: {
    asOf: "2026-10-02",
    // Block Storage 5K IOPS, EUR 0.00013 per GB-hour.
    diskPerGbMonthUsd: 0.1065,
    // A zonal flexible IPv4, EUR 0.005 an hour, billed while it exists.
    staticIpMonthlyUsd: 4.1,
    note: "billed in EUR, before VAT; converted at the ECB rate of 1.1225 on 2026-10-02",
  },
  minDiskGb: 20,
  account: {
    fields: [
      {
        env: "SCW_ACCESS_KEY",
        label: "Access key ID",
        getUrl: "https://console.scaleway.com/iam/users",
        getHint: "API keys tab, Generate API key",
        secret: false,
        ambientCovers: true,
        shape: ACCESS_KEY,
        shapeHint: "a Scaleway access key ID is SCW followed by 17 capital letters and digits",
      },
      {
        env: "SCW_SECRET_KEY",
        label: "Secret key",
        getUrl: "https://console.scaleway.com/iam/users",
        getHint: "API keys tab, Generate API key (shown once)",
        secret: true,
        ambientCovers: true,
        shape: UUID,
        shapeHint: "a Scaleway secret key looks like xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
      },
      {
        // Read by the provider itself, which puts every resource here in this Project; also a variable, for
        // the one read that does not default to it (see `data` below).
        env: "SCW_DEFAULT_PROJECT_ID",
        label: "Project ID",
        getUrl: "https://console.scaleway.com/project/settings",
        secret: false,
        ambientCovers: true,
        shape: UUID,
        shapeHint: "a Scaleway Project ID looks like xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
        tfVar: "project_id",
      },
    ],
    ambient: [{ label: "the scw CLI's sign-in (~/.config/scw/config.yaml)", files: [".config/scw/config.yaml"] }],
    // scw (scaleway-cli 2.63.0, internal/platform/terminal/terminal_client.go) and the plugin (2.84.0,
    // internal/meta/meta.go LoadProfile) read one file through scaleway-sdk-go (scw/config.go): its top-level
    // keys are the profile "default", each of `profiles.<name>` is laid over them, and the one in use is
    // $SCW_PROFILE, else `active_profile`, else "default". The plugin signs in from the profile SCW_PROFILE
    // names by itself, so no key is copied out of the file: only its Project, which the plan's read needs.
    async detect(probe) {
      // The SDK lays a key in the shell over every profile's, an empty one and an old name too (scw/env.go
      // LoadEnvProfile reads them with LookupEnv). A profile signs in with its own pair only when the shell
      // lays neither half; with both set as SCW_ACCESS_KEY and SCW_SECRET_KEY, foxden reads the shell's pair
      // itself and a profile lends only its Project, as it would to scw. Anything else is half a pair.
      const laid = [["SCW_ACCESS_KEY", "SCALEWAY_ACCESS_KEY"], ["SCW_SECRET_KEY", "SCW_TOKEN", "SCALEWAY_TOKEN", "SCALEWAY_ACCESS_KEY"]].map((names) => names.find((n) => probe.env[n] !== undefined));
      const shellPair = laid.every((n) => (n === "SCW_ACCESS_KEY" || n === "SCW_SECRET_KEY") && probe.env[n] !== "");
      if (!shellPair && laid.some((n) => n !== undefined)) return [];
      let path = scwConfigPath(probe);
      // The plugin's LoadConfig (not scw's) tries config.yml when the default config.yaml is not there.
      if (path !== null && !probe.env.SCW_CONFIG_PATH && !(await probe.exists(path))) path = path.replace(/\.yaml$/, ".yml");
      const text = path === null ? null : await probe.read(path);
      if (path === null || text === null) return [];
      let root: unknown;
      try {
        root = parse(text, GO_YAML);
      } catch {
        return [];
      }
      if (!isMap(root)) return [];
      const profiles = root.profiles ?? {};
      const active = root.active_profile ?? "default";
      if (!decodes(root) || typeof active !== "string" || !isMap(profiles) || !Object.values(profiles).every((p) => p === null || (isMap(p) && decodes(p)))) return [];
      const current = probe.env.SCW_PROFILE || active;
      // `profiles.default` is never read: "default" is always the top-level keys.
      const named = Object.entries(profiles).filter(([name, p]) => name !== "default" && isMap(p));
      const found: FoundAccount[] = [];
      for (const [name, profile] of [["default", root], ...named] as Array<[string, Record<string, unknown>]>) {
        const value = (key: string): string | undefined => {
          const v = profile[key] ?? root[key];
          return typeof v === "string" ? v : undefined;
        };
        const project = value("default_project_id");
        // A profile the SDK would refuse to make a client from cannot sign in.
        const off = ([key, shape]: [string, RegExp]) => value(key) !== undefined && !shape.test(value(key)!);
        if (!ACCESS_KEY.test(value("access_key") ?? "") || !UUID.test(value("secret_key") ?? "") || SHAPES.some(off)) continue;
        // A zone in the shell outranks every profile's, for scw and the plugin alike.
        const zone = probe.env.SCW_DEFAULT_ZONE || value("default_zone");
        found.push({
          name,
          label: `scw profile "${name}"`,
          where: probe.show(path),
          active: name === current,
          ambient: true,
          values: project === undefined ? {} : { SCW_DEFAULT_PROJECT_ID: project },
          env: { SCW_PROFILE: name },
          ...(zone ? { region: zone } : {}),
        });
      }
      return found.sort((a, b) => Number(b.active) - Number(a.active));
    },
    steps: [
      "Sign up at https://account.scaleway.com/register?service=console and confirm the email Scaleway sends.",
      "Add a card at https://console.scaleway.com/billing/payment (Payment methods, Credit card, Add a credit card). Prepaid and virtual cards are refused, and no server can be made before one is on the account.",
      "For anything bigger than PLAY2-MICRO (4 vCPU, 8 GB), press Verify your identity (optional) on https://console.scaleway.com/organization/ (a photo ID and a camera, a few minutes).",
      "Copy the Project ID shown at https://console.scaleway.com/project/settings (the default Project is fine).",
      "Open https://console.scaleway.com/iam/users, choose the API keys tab and press + Generate API key.",
      "Choose yourself as the bearer, describe it as foxden, set Expiration to Never (foxden needs the same key to delete the server), answer No, skip for now to Object Storage, and press Generate API key.",
      "Copy the Access key ID and the Secret key (the secret is shown only once); foxden asks for each of them and the Project ID in turn: paste it here.",
    ],
    permissions:
      "an API key whose bearer is your own user, which carries your own access; or, least privilege, an IAM application with one policy rule on the Project granting InstancesFullAccess and BlockStorageFullAccess, and an API key generated for that application",
    // The SDK lets SCW_* in the environment win over any ~/.config/scw profile, so pasted keys cannot mix with
    // one: and blanking SCW_DEFAULT_ZONE or the like would break it (set but empty is an error, not unset).
    // SCW_PROFILE alone it reads as unset when empty (scw/config.go GetActiveProfile): one left in the shell
    // naming a profile the file lacks stops the plugin before pasted keys are even read.
    conflicts: ["SCW_PROFILE"],
  },
  prerequisites: [
    "a payment method on the Organization: a credit or debit card (prepaid and virtual cards are refused) or a SEPA mandate",
    "identity verification for anything bigger than PLAY2-MICRO (4 vCPU, 8 GB); until then Scaleway allows none of those sizes",
    "room in the account's quotas: before identity verification, 5 PLAY2-NANO, 3 PLAY2-MICRO and 500 GB of Block Storage in all",
    "the size in stock in the chosen zone; when one zone is out of it, another zone sells it at the same price",
  ],
  document: () => ({
    terraform: pinned("scaleway", scaleway.terraform),
    variable: {
      // Null when the scw CLI's sign-in supplies the Project instead of foxden.
      project_id: { type: "string", default: null },
    },
    // SCW_DEFAULT_ZONE in the shell outranks this block, so every zonal resource below names its zone too.
    provider: { scaleway: { zone: "${var.region}" } },
    data: {
      // A read the plan must make, so a wrong key fails at `plan`: before anything is created. An Instances
      // list is the cheapest one the least-privilege key may make; it is not scoped to the default Project
      // by itself, and a key whose rights stop at the Project should not be asked to list the Organization.
      scaleway_instance_servers: { this: { name: "${var.name}", zone: "${var.region}", project_id: "${var.project_id}" } },
    },
    resource: {
      // No scaleway_iam_ssh_key: Scaleway writes every key in the Project onto root of every Instance in it at
      // each boot (past cloud-init's disable_root), so foxden's per-server key there would be root on the
      // operator's other servers. The deploy user gets its key from cloud-init, the only login foxden uses.
      scaleway_instance_ip: { this: { type: "routed_ipv4", zone: "${var.region}" } },
      scaleway_instance_security_group: {
        this: {
          name: "${var.name}-fw",
          zone: "${var.region}",
          stateful: true,
          inbound_default_policy: "drop",
          outbound_default_policy: "accept",
          // An empty ip_range means IPv4 only, so IPv6 is a rule of its own.
          inbound_rule: [22, 80, 443].flatMap((port) => ALL.map((range) => ({ action: "accept", protocol: "TCP", port, ip_range: range }))),
        },
      },
      scaleway_instance_server: {
        this: {
          name: "${var.name}",
          zone: "${var.region}",
          type: "${var.instance_type}",
          image: "ubuntu_noble",
          ip_id: "${scaleway_instance_ip.this.id}",
          security_group_id: "${scaleway_instance_security_group.this.id}",
          root_volume: [{ volume_type: "sbs_volume", size_in_gb: "${var.disk_gb}", delete_on_termination: true }],
          // Plain text under the cloud-init key: the Instances API takes no base64 or gzip.
          user_data: { "cloud-init": "${var.user_data}" },
          // A new image is replace-on-change and new user data is pushed to the running box: a later edit must
          // touch neither. The server has no SSH-key field.
          lifecycle: { ignore_changes: ["user_data", "image"] },
        },
      },
    },
    output: {
      ipv4: { value: "${scaleway_instance_ip.this.address}" },
      server_id: { value: "${scaleway_instance_server.this.id}" },
    },
  }),
  explain(output) {
    if (/denied authentication/i.test(output)) {
      return /expired/i.test(output)
        ? "Scaleway says this API key has expired. Generate a new one under IAM, API keys (https://console.scaleway.com/iam/users) and use that."
        : "Scaleway did not accept the API key. Check both values you pasted (the access key ID starts with SCW), and that the key has not been deleted.";
    }
    if (/invalid (access key|secret key|project ID) format|(access key|secret key|project ID) cannot be empty/i.test(output)) {
      return "the Scaleway access key, secret key or Project ID is not in the shape Scaleway uses; copy them again from the console.";
    }
    if (/insufficient permissions/i.test(output)) {
      return "Scaleway recognised the API key but it may not do this: its bearer needs InstancesFullAccess and BlockStorageFullAccess on the Project.";
    }
    if (/quota exceeded/i.test(output)) {
      return /\(0\/0\)/.test(output)
        ? "Scaleway allows none of this size on the account yet. Add a payment method, and for anything above PLAY2-MICRO verify your identity at https://console.scaleway.com/organization/."
        : "Scaleway's quota for this account is reached. Delete an unused server, flexible IP or volume, or ask Scaleway support to raise it.";
    }
    if (/out of stock/i.test(output)) {
      return "Scaleway has none of that size left in this zone right now. Choose another zone (every zone foxden lists charges the same), or try again later.";
    }
    return null;
  },
};
