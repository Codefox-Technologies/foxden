/**
 * Oracle Cloud: OCI Compute. Its x86 servers have no fixed sizes: a shape
 * (VM.Standard.E4.Flex) takes any count of OCPUs and GB of memory, and one OCPU
 * is one core, two vCPUs. So each type below is foxden's name for one such pair,
 * and the document turns the name back into a shape_config. The boot disk is
 * sized apart, and the sign-in is an API signing key: ~/.oci/config, or the
 * four values from its Configuration file preview, pasted.
 *
 * Read from oracle/oci v9.8.0's docs and schema (core_instance, core_security_list,
 * provider.go), Oracle's price list (updated 2026-10-01) and its service limits
 * page, on 2026-10-02. What a fresh account trips on: the free trial deletes a
 * paid server when it ends unless the account is upgraded to Pay As You Go; only
 * the home region works until another is subscribed; a new account may run 6 E4
 * OCPUs and 96 GB in all; and "Out of host capacity" in a busy region.
 */
import { parseIni } from "../detect.ts";
import { type CloudProvider, type DetectProbe, type FoundAccount, type InstanceType, pinned } from "./types.ts";

const SHAPE = "VM.Standard.E4.Flex";
const ANY_IPV4 = "0.0.0.0/0";

// E4 at $0.025 per OCPU-hour and $0.0015 per GB-hour, the same in every commercial
// region, times 730. Nothing above 6 OCPU / 96 GB: a new account's E4 limit.
const types: readonly InstanceType[] = [
  { name: "E4.Flex-2vcpu-4gb", vcpu: 2, ramGb: 4, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 22.63 },
  { name: "E4.Flex-2vcpu-8gb", vcpu: 2, ramGb: 8, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 27.01 },
  { name: "E4.Flex-4vcpu-8gb", vcpu: 4, ramGb: 8, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 45.26 },
  { name: "E4.Flex-4vcpu-16gb", vcpu: 4, ramGb: 16, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 54.02 },
  { name: "E4.Flex-6vcpu-12gb", vcpu: 6, ramGb: 12, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 67.89 },
  { name: "E4.Flex-8vcpu-16gb", vcpu: 8, ramGb: 16, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 90.52 },
  { name: "E4.Flex-8vcpu-32gb", vcpu: 8, ramGb: 32, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 108.04 },
  { name: "E4.Flex-12vcpu-24gb", vcpu: 12, ramGb: 24, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 135.78 },
  { name: "E4.Flex-12vcpu-64gb", vcpu: 12, ramGb: 64, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 179.58 },
];

type Section = Record<string, string>;

/** A profile's lines with the keys in lower case, as the Go SDK and Python's configparser both read them. */
function folded(section: Section | undefined): Section {
  return Object.fromEntries(Object.entries(section ?? {}).map(([key, value]) => [key.toLowerCase(), value]));
}

const SIGN_IN_LINES = ["user", "tenancy", "fingerprint", "key_file", "security_token_file"];

/** How the plugin signs in from one profile's own lines: an API key, or the session `oci session authenticate`
 * writes (a token file and no user). The Go SDK takes the key id from the first section with a whole one and the key
 * from the first with a key_file, so a profile with only some of these lines would sign as DEFAULT or with a mixed pair. */
function signIn(s: Section): "ApiKey" | "SecurityToken" | null {
  if (!s.tenancy || !s.fingerprint || !s.key_file) return null;
  if (s.user) return "ApiKey";
  return s.security_token_file ? "SecurityToken" : null;
}

/** The profile in use: OCI_CLI_PROFILE, then the plugin's OCI_CONFIG_FILE_PROFILE, then `default_profile` under
 * [OCI_CLI_SETTINGS] in the first rc file that exists: ~/.oci/oci_cli_rc, OCI_CLI_RC_FILE's, ~/.oci/cli-defaults. */
async function currentProfile(probe: DetectProbe, home: string | null, expand: (path: string) => string | null): Promise<string> {
  const named = probe.env.OCI_CLI_PROFILE || probe.env.OCI_CONFIG_FILE_PROFILE;
  if (named) return named;
  const rcFile = probe.env.OCI_CLI_RC_FILE ? expand(probe.env.OCI_CLI_RC_FILE) : null;
  for (const rc of [home && `${home}/.oci/oci_cli_rc`, rcFile, home && `${home}/.oci/cli-defaults`]) {
    if (!rc || !(await probe.exists(rc))) continue;
    return folded(parseIni((await probe.read(rc)) ?? "").get("OCI_CLI_SETTINGS")).default_profile || "DEFAULT";
  }
  return "DEFAULT";
}

/**
 * The oci CLI's profiles (oci-cli 3.94.1, cli_root.py; oci 2.187.1's config.py): its file is OCI_CLI_CONFIG_FILE,
 * else ~/.oci/config if it exists, else OCI_CONFIG_FILE, else ~/.oraclebmc/config. The plugin (oracle/oci 9.8.0,
 * provider.go; oci-go-sdk 65.126.1) reads ~/.oci/config by itself, and a profile other than DEFAULT only from there,
 * picked by OCI_CONFIG_FILE_PROFILE: so a profile in that file is left for the plugin to sign in from (a key's
 * passphrase too, and a session with OCI_AUTH=SecurityToken), while one from any other file has its API key's four
 * values handed over. A profile with no sign-in lines of its own signs in as DEFAULT does. On Windows both read the
 * user profile, never HOME.
 */
async function ociAccounts(probe: DetectProbe): Promise<FoundAccount[]> {
  const found: FoundAccount[] = [];
  const env = probe.env;
  // The plugin's own variables, which it reads ahead of any file (provider.go puts them before the profile). With all
  // three of a key's id here it signs with that id whichever profile is named, so while they are set an API-key
  // profile of anyone else would sign in as this shell's user: and is no way in.
  const keyId = env.OCI_TENANCY_OCID && env.OCI_USER_OCID && env.OCI_FINGERPRINT ? `${env.OCI_TENANCY_OCID}/${env.OCI_USER_OCID}/${env.OCI_FINGERPRINT}` : null;
  const shell = keyId !== null && !!(env.OCI_PRIVATE_KEY_PATH || env.OCI_PRIVATE_KEY);
  if (shell) {
    found.push({
      name: "OCI_TENANCY_OCID",
      label: "OCI_TENANCY_OCID and its API key in this shell",
      active: true,
      ambient: true,
      values: { OCI_COMPARTMENT_OCID: env.OCI_TENANCY_OCID! },
      // So a session or instance principal named by a stray OCI_AUTH cannot sign in in its place.
      env: { OCI_AUTH: "ApiKey" },
      ...(env.OCI_REGION ? { region: env.OCI_REGION.toLowerCase() } : {}),
    });
  }
  const home = ((probe.platform === "win32" && env.USERPROFILE) || probe.home)?.replace(/\\/g, "/") ?? null;
  const expand = (path: string): string | null => (/^~([\\/]|$)/.test(path) ? (home === null ? null : `${home}${path.slice(1)}`) : path);
  const plugins = home === null ? null : `${home}/.oci/config`;
  let path: string | null;
  if (env.OCI_CLI_CONFIG_FILE) path = expand(env.OCI_CLI_CONFIG_FILE);
  else if (plugins !== null && (await probe.exists(plugins))) path = plugins;
  else if (env.OCI_CONFIG_FILE) path = expand(env.OCI_CONFIG_FILE);
  else path = home === null ? null : `${home}/.oraclebmc/config`;
  const text = path === null ? null : await probe.read(path);
  if (path === null || text === null) return found;
  const ambient = path.replace(/\\/g, "/") === plugins;
  const ini = parseIni(text);
  const fallback = folded(ini.get("DEFAULT"));
  const current = await currentProfile(probe, home, expand);
  for (const [name, section] of ini) {
    if (name === "") continue;
    const own = folded(section);
    const from = name !== "DEFAULT" && !SIGN_IN_LINES.some((key) => own[key]) ? fallback : own;
    const how = signIn(from);
    // A session is read from its own profile alone, so one borrowed from DEFAULT is no sign-in.
    if (how === null || (from !== own && how !== "ApiKey")) continue;
    if (how === "ApiKey" && keyId !== null && `${from.tenancy}/${from.user}/${from.fingerprint}` !== keyId) continue;
    const region = (own.region || fallback.region || "").toLowerCase();
    const account = { name, where: probe.show(path), active: !shell && name === current, ...(region !== "" ? { region } : {}) };
    if (ambient) {
      found.push({
        ...account,
        label: `oci ${how === "ApiKey" ? "profile" : "session"} "${name}"`,
        ambient: true,
        // The tenancy is the root compartment; the selectors are set even for DEFAULT, so a stray one in the shell loses.
        values: { OCI_COMPARTMENT_OCID: from.tenancy! },
        env: { OCI_CONFIG_FILE_PROFILE: name, OCI_AUTH: how },
      });
    } else if (how === "ApiKey" && !from.pass_phrase && !from.passphrase) {
      // A passphrase is a secret with no field to carry it, and a session needs ~/.oci/config: neither is handed over.
      found.push({
        ...account,
        label: `oci profile "${name}"`,
        ambient: false,
        values: {
          OCI_TENANCY_OCID: from.tenancy!,
          OCI_USER_OCID: from.user!,
          OCI_FINGERPRINT: from.fingerprint!,
          // Expanded as the CLI does: the plugin expands only ~ and the system's own separator, so not ~/ on Windows.
          OCI_PRIVATE_KEY_PATH: expand(from.key_file!) ?? from.key_file!,
          OCI_COMPARTMENT_OCID: from.tenancy!,
        },
      });
    }
  }
  return found;
}

export const oracle: CloudProvider = {
  id: "oracle",
  name: "Oracle Cloud",
  blurb: "sizes cut to fit at low prices, with 10 TB a month of free traffic",
  needs: "an API signing key and the tenancy OCID",
  signUpUrl: "https://signup.cloud.oracle.com/",
  terraform: { source: "oracle/oci", version: "9.8.0" },
  // An account can use only its home region (chosen at sign-up, for good) until it subscribes to another.
  regions: [
    { id: "us-ashburn-1", label: "US East, Ashburn", continent: "north-america" },
    { id: "us-phoenix-1", label: "US West, Phoenix", continent: "north-america" },
    { id: "us-chicago-1", label: "US Midwest, Chicago", continent: "north-america" },
    { id: "ca-toronto-1", label: "Canada, Toronto", continent: "north-america" },
    { id: "sa-saopaulo-1", label: "Brazil, Sao Paulo", continent: "south-america" },
    { id: "uk-london-1", label: "UK, London", continent: "europe" },
    { id: "eu-frankfurt-1", label: "Germany, Frankfurt", continent: "europe" },
    { id: "eu-amsterdam-1", label: "Netherlands, Amsterdam", continent: "europe" },
    { id: "eu-paris-1", label: "France, Paris", continent: "europe" },
    { id: "me-dubai-1", label: "UAE, Dubai", continent: "middle-east" },
    { id: "ap-mumbai-1", label: "India, Mumbai", continent: "asia" },
    { id: "ap-singapore-1", label: "Singapore", continent: "asia" },
    { id: "ap-tokyo-1", label: "Japan, Tokyo", continent: "asia" },
    { id: "ap-sydney-1", label: "Australia, Sydney", continent: "oceania" },
  ],
  types,
  pricing: {
    asOf: "2026-10-02",
    // Block storage at $0.0255/GB-month plus the Balanced default of 10 performance units at $0.0017 each.
    diskPerGbMonthUsd: 0.0425,
    // The ephemeral address comes with the server; Oracle bills no public IPv4.
    staticIpMonthlyUsd: 0,
    note: "the first 200 GB of disk in the home region is Always Free",
  },
  // Oracle's floor for a boot volume.
  minDiskGb: 50,
  account: {
    fields: [
      {
        env: "OCI_TENANCY_OCID",
        label: "tenancy OCID",
        getUrl: "https://cloud.oracle.com",
        getHint: "Profile menu, Tenancy, copy the OCID under Tenancy Information",
        secret: false,
        ambientCovers: true,
        shape: /^ocid1\.tenancy\.oc[0-9]+\.\.[a-z0-9]{20,}$/,
        shapeHint: "a tenancy OCID starts with ocid1.tenancy.oc1.. (the tenancy= line of the preview)",
      },
      {
        env: "OCI_USER_OCID",
        label: "user OCID",
        getUrl: "https://cloud.oracle.com",
        getHint: "Profile menu, User settings, copy the OCID under User Information",
        secret: false,
        ambientCovers: true,
        shape: /^ocid1\.user\.oc[0-9]+\.\.[a-z0-9]{20,}$/,
        shapeHint: "a user OCID starts with ocid1.user.oc1.. (the user= line of the preview)",
      },
      {
        env: "OCI_FINGERPRINT",
        label: "API key fingerprint",
        getUrl: "https://cloud.oracle.com",
        getHint: "Profile menu, User settings, API keys, Add API key, then copy the fingerprint",
        secret: false,
        ambientCovers: true,
        shape: /^([0-9a-f]{2}:){15}[0-9a-f]{2}$/,
        shapeHint: "a fingerprint is 16 pairs of hex digits joined by colons (the fingerprint= line of the preview)",
      },
      {
        // The key itself never passes through foxden: the provider reads the file (and expands ~/).
        env: "OCI_PRIVATE_KEY_PATH",
        label: "private key file (.pem)",
        getUrl: "https://cloud.oracle.com",
        getHint: "Profile menu, User settings, API keys, Add API key, Download private key",
        secret: false,
        ambientCovers: true,
        shape: /^(~\/|\/|[A-Za-z]:[\\/])\S/,
        shapeHint: "the full path of the .pem file you downloaded, starting with / or ~/",
      },
      {
        // No Oracle tool reads a compartment from the environment, so this name is foxden's own.
        env: "OCI_COMPARTMENT_OCID",
        label: "compartment OCID",
        getUrl: "https://cloud.oracle.com",
        getHint: "the tenancy OCID is the root compartment; or Identity and Security, Compartments",
        secret: false,
        shape: /^ocid1\.(tenancy|compartment)\.oc[0-9]+\.\.[a-z0-9]{20,}$/,
        shapeHint: "a compartment OCID starts with ocid1.compartment. (or use the tenancy OCID, the root compartment)",
        tfVar: "compartment_id",
      },
    ],
    // The Go SDK reads ~/.oci/config (or, only when that is missing, the file OCI_CONFIG_FILE names), then ~/.oraclebmc/config.
    // OCI_CONFIG_FILE is not a sign-in by itself: set to a file that is not there, the SDK quietly falls back.
    ambient: [{ label: "the OCI CLI's sign-in (~/.oci/config)", files: [".oci/config", ".oraclebmc/config"] }],
    detect: ociAccounts,
    steps: [
      "Sign up at https://signup.cloud.oracle.com/ (a card is needed to verify you). The Home Region you choose there is permanent and the only one the account can use at first, so pick one foxden lists, such as US East (Ashburn) or Germany Central (Frankfurt), then wait for the email saying the account is ready.",
      "Sign in at https://cloud.oracle.com/, open the menu, choose Billing & Cost Management, then Upgrade and Manage Payment, and press Upgrade your account under Pay As You Go. A free trial deletes the server when it ends. Oracle emails when the upgrade is done.",
      "Open the Profile menu (top right), choose My profile (User settings on older consoles), find API keys and press Add API key.",
      "Leave Generate API key pair selected, press Download private key, then Add. Keep the .pem file, for example as ~/.oci/foxden.pem, readable only by you (chmod 600).",
      "A Configuration file preview appears. If you use the oci CLI, save it as ~/.oci/config with key_file set to the .pem's path; foxden then asks only for the compartment.",
      "The tenancy value (ocid1.tenancy.oc1..) is also the compartment OCID, and the private key file is the .pem's full path. For each value foxden asks for, copy the matching line of the preview and paste it here.",
    ],
    permissions:
      "the user who signed up is an administrator and needs nothing more; a separate user needs a group allowed to manage instance-family, virtual-network-family and volume-family in the compartment",
    // A pasted sign-in loses to a key in the environment, a profile name sends the plugin to ~/.oci/config,
    // and OCI_AUTH switches the mode; blank, each falls back to its default.
    conflicts: ["OCI_PRIVATE_KEY", "OCI_CONFIG_FILE_PROFILE", "OCI_AUTH"],
  },
  prerequisites: [
    "an account Oracle has finished setting up, upgraded to Pay As You Go (a free trial deletes paid servers when it ends)",
    "the region chosen must be the account's home region, or one it has subscribed to (region menu, Manage regions)",
    "room under the E4 limits: a new account may run 6 OCPUs (12 vCPU) and 96 GB of E4 in all; more is a service limit request",
  ],
  // Oracle's Ubuntu image loads /etc/iptables/rules.v4 at boot, whose INPUT chain ends in a REJECT for all but
  // tcp/22: so the security list alone leaves 80/443 closed in the guest, and a ufw rule added later lands after
  // that REJECT. Accept the two ports ahead of it, and save, so a reboot before `foxden init` keeps them.
  bootCommands: [
    ["iptables", "-I", "INPUT", "-p", "tcp", "--dport", "80", "-j", "ACCEPT"],
    ["iptables", "-I", "INPUT", "-p", "tcp", "--dport", "443", "-j", "ACCEPT"],
    ["netfilter-persistent", "save"],
  ],
  document: () => ({
    terraform: pinned("oci", oracle.terraform),
    // The sign-in comes from OCI_* in the environment, else ~/.oci/config; the region here overrides both.
    provider: { oci: { region: "${var.region}" } },
    variable: {
      compartment_id: { type: "string", description: "The compartment everything is made in; the tenancy OCID is the root one." },
    },
    locals: {
      // Each type's name back to the shape_config it stands for: on x86, one OCPU is two vCPUs.
      sizes: Object.fromEntries(types.map((t) => [t.name, { ocpus: t.vcpu / 2, memory_in_gbs: t.ramGb }])),
      size: "${local.sizes[var.instance_type]}",
    },
    data: {
      // A signed read the plan must make, so a wrong key, region or compartment fails at `plan`: before anything
      // is created. It is also where the server goes: the first availability domain.
      oci_identity_availability_domains: { this: { compartment_id: "${var.compartment_id}" } },
      // Image ids differ per region and a new build ships monthly: the newest full x86 Ubuntu 24.04 for the shape.
      // The name filter drops the Minimal builds (and aarch64, which the shape already excludes).
      oci_core_images: {
        ubuntu: {
          compartment_id: "${var.compartment_id}",
          operating_system: "Canonical Ubuntu",
          operating_system_version: "24.04",
          shape: SHAPE,
          state: "AVAILABLE",
          sort_by: "TIMECREATED",
          sort_order: "DESC",
          filter: [{ name: "display_name", values: ["^Canonical-Ubuntu-24\\.04-[0-9]{4}\\.[0-9]{2}\\.[0-9]{2}-[0-9]+$"], regex: true }],
        },
      },
    },
    resource: {
      oci_core_vcn: { this: { compartment_id: "${var.compartment_id}", display_name: "${var.name}-vcn", cidr_blocks: ["10.0.0.0/16"] } },
      oci_core_internet_gateway: {
        this: { compartment_id: "${var.compartment_id}", vcn_id: "${oci_core_vcn.this.id}", display_name: "${var.name}-igw", enabled: true },
      },
      oci_core_route_table: {
        this: {
          compartment_id: "${var.compartment_id}",
          vcn_id: "${oci_core_vcn.this.id}",
          display_name: "${var.name}-rt",
          route_rules: [{ destination: ANY_IPV4, destination_type: "CIDR_BLOCK", network_entity_id: "${oci_core_internet_gateway.this.id}" }],
        },
      },
      oci_core_security_list: {
        this: {
          compartment_id: "${var.compartment_id}",
          vcn_id: "${oci_core_vcn.this.id}",
          display_name: "${var.name}-fw",
          // Protocol by number: 6 is TCP, 1 is ICMP. IPv4 only, the network has no IPv6 for anyone to reach.
          ingress_security_rules: [
            ...[22, 80, 443].map((port) => ({ protocol: "6", source: ANY_IPV4, source_type: "CIDR_BLOCK", stateless: false, tcp_options: { min: port, max: port } })),
            // "Fragmentation needed", which Oracle's own default list lets in: without it, path MTU discovery
            // fails and a large HTTPS response can hang.
            { protocol: "1", source: ANY_IPV4, source_type: "CIDR_BLOCK", stateless: false, icmp_options: { type: 3, code: 4 } },
          ],
          egress_security_rules: [{ protocol: "all", destination: ANY_IPV4, destination_type: "CIDR_BLOCK", stateless: false }],
        },
      },
      oci_core_subnet: {
        this: {
          compartment_id: "${var.compartment_id}",
          vcn_id: "${oci_core_vcn.this.id}",
          display_name: "${var.name}-subnet",
          cidr_block: "10.0.0.0/24",
          route_table_id: "${oci_core_route_table.this.id}",
          security_list_ids: ["${oci_core_security_list.this.id}"],
          prohibit_public_ip_on_vnic: false,
        },
      },
      oci_core_instance: {
        this: {
          compartment_id: "${var.compartment_id}",
          availability_domain: "${data.oci_identity_availability_domains.this.availability_domains[0].name}",
          display_name: "${var.name}",
          shape: SHAPE,
          shape_config: { ocpus: "${local.size.ocpus}", memory_in_gbs: "${local.size.memory_in_gbs}" },
          source_details: {
            source_type: "image",
            source_id: "${data.oci_core_images.ubuntu.images[0].id}",
            boot_volume_size_in_gbs: "${var.disk_gb}",
          },
          // An ephemeral address is the stable one here: it stays through stop and start and goes only with the
          // server. A reserved one can be attached only after launch, which would leave cloud-init's first boot
          // with no way out to the internet.
          create_vnic_details: { subnet_id: "${oci_core_subnet.this.id}", assign_public_ip: "true" },
          // Oracle hands user_data to cloud-init only as base64.
          metadata: { ssh_authorized_keys: "${trimspace(var.ssh_public_key)}", user_data: "${base64encode(var.user_data)}" },
          // Destroy gives the disk back too, rather than leaving it billed.
          preserve_boot_volume: false,
          // A changed user_data or SSH key replaces the server; a newer image swaps its boot disk in place; the
          // domain list may reorder. None of them may ever cost the box its data.
          lifecycle: { ignore_changes: ["metadata", "source_details", "availability_domain"] },
        },
      },
    },
    output: {
      ipv4: { value: "${oci_core_instance.this.public_ip}" },
      server_id: { value: "${oci_core_instance.this.id}" },
    },
  }),
  explain(output) {
    if (/did not find a proper configuration|can not create client|can not read private key/i.test(output)) {
      return "Oracle's Terraform found no complete API key. Set ~/.oci/config up from Add API key's Configuration file preview (key_file must point at the .pem), or give foxden the user, fingerprint, tenancy and .pem path.";
    }
    if (/\b401-NotAuthenticated\b/.test(output)) {
      return "Oracle did not accept the API key. Check that the user, fingerprint and .pem match a key under My profile, API keys (a key added a minute ago may not work yet), and that the region is the account's home region or one it subscribes to. A session from oci session authenticate lasts an hour, and once it has run out only oci session authenticate makes a new one (oci session refresh works only before then).";
    }
    if (/\b404-NotAuthorizedOrNotFound\b/.test(output)) {
      return "Oracle found nothing this user may use there. Check the compartment OCID (the tenancy OCID will do), that the region is the account's home region or a subscribed one, and that the user may manage instances and networks in that compartment.";
    }
    if (/Out of host capacity/i.test(output)) {
      return "Oracle has no spare E4 capacity in that region's first availability domain right now. Try again later, or choose another region.";
    }
    if (/\b400-LimitExceeded\b|service limits? (were|was) exceeded/i.test(output)) {
      return "Oracle's limit on E4 cores or memory for this account is reached (a new account gets 6 OCPUs and 96 GB, and none once a free trial ends without upgrading). Pick a smaller size, delete an unused instance, or ask for more under Governance & Administration, Limits, Quotas and Usage.";
    }
    if (/Invalid index[\s\S]*oci_core_images/.test(output)) {
      return "Oracle lists no Ubuntu 24.04 image for the E4 shape in that region. Choose another region.";
    }
    return null;
  },
};
