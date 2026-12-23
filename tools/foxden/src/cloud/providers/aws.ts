/**
 * AWS: EC2. One server in the region's default network, reached by an
 * Elastic IP. The disk is a gp3 volume sized apart from the type, so the
 * types are a ladder of CPU and memory alone: burstable t3a for one product,
 * then fixed-performance m6a from four vCPUs, where several products and
 * Arctic's headless browser keep the CPUs busy and t3a's credits would bill
 * more than m6a costs. c6a is m6a's compute-optimised sibling (2 GB a vCPU),
 * the cheapest steady CPU for Arctic, whose manifest keeps it off t3a.
 *
 * Read from hashicorp/aws v6.67.0's docs and source, AWS's own price feed and
 * its IAM and billing docs, on 2026-10-02. What a fresh account trips on: the
 * Free plan (it refuses every type here, and closes the account after six
 * months), a vCPU quota below the server's, a deleted default VPC: and the
 * price, which moves by region: the figures are the US regions', Sao Paulo
 * is 60% more.
 */
import { parseIni } from "../detect.ts";
import { type CloudProvider, type FoundAccount, pinned } from "./types.ts";

/** Canonical's AWS account: the only owner whose "ubuntu-noble" images are Ubuntu's own. */
const CANONICAL = "099720109477";
const INBOUND = { ssh: 22, http: 80, https: 443 };

type Section = Record<string, string>;

interface Profile {
  values: Section;
  /** The file it signs in from: the credentials file when its section there holds the sign-in, else where it is first named. */
  where: string;
  /** Half a key pair in either file, which the SDK refuses the whole profile for. */
  broken: boolean;
}

/** How the plugin signs in through a profile. */
type SignIn = "keys" | "role" | "web identity" | "sso" | "login" | "process";

/** A name the aws CLI (configparser, then shlex) and the plugin's SDK read alike: no spaces, no quotes, and no
 * `#` or `;`, where the SDK cuts a header short. */
const PROFILE_NAME = /^[^\s"'#;]+$/;
/** What, in a credentials-file section, makes that file the one the profile signs in from. */
const SIGN_IN_KEYS = ["aws_access_key_id", "role_arn", "credential_process", "web_identity_token_file", "sso_session", "sso_start_url", "login_session"];
/** One of these a profile, and the first three assume `role_arn`. */
const CREDENTIAL_TYPES = ["source_profile", "credential_source", "web_identity_token_file", "credential_process"];
/** Roles assumed one from another, at most; real chains are one or two deep. */
const MAX_CHAIN = 16;
/** A path the plugin can open from where Terraform runs it (foxden's server directory): not relative, no `~`. */
const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/;

/** A header the SDK reads as one and parseIni would not: indented, or with a comment after it (internal/ini/tokenize.go asProfile). */
function sdkHeaders(text: string): string {
  return text.replace(/^[ \t]*(\[[^\]\r\n#;]*\])[ \t]*(?:[#;][^\r\n]*)?$/gm, "$1");
}

/** Keys as the SDK and configparser read them, in any case; values as the SDK does: a ` #` or ` ;` comment cut
 * and one pair of quotes dropped (internal/ini/strings.go trimPropertyComment, legacyStrconv). */
function sdkSection(section: Section): Section {
  return Object.fromEntries(
    Object.entries(section).map(([k, v]) => {
      const value = v.split(/(?:^|[ \t])[#;]/)[0]!.trim();
      return [k.toLowerCase(), /^(["']).*\1$/.test(value) && value.length > 1 ? value.slice(1, -1) : value];
    }),
  );
}

/** `[default]` and `[profile <name>]` in the config file, `[<name>]` in the credentials file, merged, the credentials file winning. */
function awsProfiles(files: ReadonlyArray<{ path: string; sections: Map<string, Section>; credentials: boolean }>): Map<string, Profile> {
  const out = new Map<string, Profile>();
  for (const { path, sections, credentials } of files) {
    for (const [section, raw] of sections) {
      const name = credentials ? (/^profile\s/.test(section) ? "" : section) : section === "default" ? section : (/^profile[ \t]+(.+)$/.exec(section)?.[1] ?? "");
      if (!PROFILE_NAME.test(name)) continue;
      const values = sdkSection(raw);
      const prior = out.get(name);
      out.set(name, {
        values: { ...prior?.values, ...values },
        where: prior === undefined || (credentials && SIGN_IN_KEYS.some((k) => k in values)) ? path : prior.where,
        broken: (prior?.broken ?? false) || ("aws_access_key_id" in values) !== ("aws_secret_access_key" in values),
      });
    }
  }
  return out;
}

interface Machine {
  profiles: Map<string, Profile>;
  /** The config file's `[sso-session <name>]` sections. */
  sessions: Map<string, Section>;
  container: boolean;
}

/**
 * How the plugin signs in through a profile, or null where it cannot: aws-sdk-go-v2 config v1.33.5's
 * resolveCredsFromProfile and the checks before it (shared_config.go). A profile holding only a region falls
 * through to EC2's metadata service, which is no sign-in on the operator's own machine.
 */
function signIn(name: string, m: Machine, seen: ReadonlySet<string> = new Set()): SignIn | null {
  const profile = m.profiles.get(name);
  if (profile === undefined || profile.broken) return null;
  const v = profile.values;
  const has = (key: string): boolean => (v[key] ?? "") !== "";
  if (CREDENTIAL_TYPES.filter(has).length > 1) return null;
  if (CREDENTIAL_TYPES.slice(0, 3).some(has) && !has("role_arn")) return null;
  const keys = has("aws_access_key_id") && has("aws_secret_access_key");
  if (has("source_profile")) {
    const source = v.source_profile!;
    // Its own source only when it holds the keys the role is assumed with; and a source that signs in only through
    // `aws login` is refused (the SDK's hasCredentials leaves login_session out).
    if (source === name) return keys ? "role" : null;
    // A loop signs in to nothing, and neither does a chain deeper than anyone writes: following one a whole file
    // deep, for every profile in it, would take minutes.
    if (seen.has(source) || seen.size >= MAX_CHAIN) return null;
    const via = signIn(source, m, new Set([...seen, name]));
    return via !== null && via !== "login" ? "role" : null;
  }
  if (keys) return "keys";
  if (has("credential_source")) {
    // Environment never assumes its role through AWS_PROFILE: keys in the shell are then used as they are, and
    // without them the role is asked for with empty ones.
    const from = v.credential_source;
    return (from === "EcsContainer" && m.container) || from === "Ec2InstanceMetadata" ? "role" : null;
  }
  if (has("web_identity_token_file")) return "web identity";
  if (["sso_session", "sso_start_url", "sso_region", "sso_account_id", "sso_role_name"].some(has)) {
    // The account and role are the profile's; the start URL and region are its sso-session's, or its own.
    const session = has("sso_session") ? m.sessions.get(v.sso_session!.trim()) : v;
    const agrees = (key: string): boolean => session !== undefined && (session[key] ?? "") !== "" && (!has(key) || v[key] === session[key]);
    return has("sso_account_id") && has("sso_role_name") && agrees("sso_start_url") && agrees("sso_region") ? "sso" : null;
  }
  if (has("login_session")) return "login";
  if (has("credential_process")) return "process";
  return null;
}

export const aws: CloudProvider = {
  id: "aws",
  name: "AWS",
  blurb: "the largest cloud, near almost anyone; more steps to set up than most",
  needs: "an access key (ID and secret)",
  signUpUrl: "https://signin.aws.amazon.com/signup?request_type=register",
  terraform: { source: "hashicorp/aws", version: "6.67.0" },
  // Every one is enabled on a new account (no opt-in) and offers every type below. Mumbai is left out: it is a
  // third cheaper than everywhere else for these types, and an estimate read off it would mislead everyone else.
  regions: [
    { id: "us-east-1", label: "US East, N. Virginia", continent: "north-america" },
    { id: "us-east-2", label: "US East, Ohio", continent: "north-america" },
    { id: "us-west-2", label: "US West, Oregon", continent: "north-america" },
    { id: "ca-central-1", label: "Canada, Montreal", continent: "north-america" },
    { id: "sa-east-1", label: "Brazil, Sao Paulo", continent: "south-america" },
    { id: "eu-west-1", label: "Ireland, Dublin", continent: "europe" },
    { id: "eu-west-2", label: "UK, London", continent: "europe" },
    { id: "eu-west-3", label: "France, Paris", continent: "europe" },
    { id: "eu-central-1", label: "Germany, Frankfurt", continent: "europe" },
    { id: "ap-southeast-1", label: "Singapore", continent: "asia" },
    { id: "ap-northeast-1", label: "Japan, Tokyo", continent: "asia" },
    { id: "ap-southeast-2", label: "Australia, Sydney", continent: "oceania" },
  ],
  // t3a idles cheaply and bursts past its baseline (20-30% a vCPU) at $0.05 per vCPU-hour; m6a and c6a have no
  // credits. c6a's on-demand us-east-1 rates ($0.0765 an hour for the large) were read on 2026-10-06.
  types: [
    { name: "t3a.medium", vcpu: 2, ramGb: 4, cpu: "burstable", includedDiskGb: null, priceMonthlyUsd: 27.45 },
    { name: "t3a.large", vcpu: 2, ramGb: 8, cpu: "burstable", includedDiskGb: null, priceMonthlyUsd: 54.9 },
    { name: "c6a.large", vcpu: 2, ramGb: 4, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 55.85 },
    { name: "c6a.xlarge", vcpu: 4, ramGb: 8, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 111.69 },
    { name: "m6a.xlarge", vcpu: 4, ramGb: 16, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 126.14 },
    { name: "c6a.2xlarge", vcpu: 8, ramGb: 16, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 223.38 },
    { name: "m6a.2xlarge", vcpu: 8, ramGb: 32, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 252.29 },
    { name: "c6a.4xlarge", vcpu: 16, ramGb: 32, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 446.76 },
    { name: "m6a.4xlarge", vcpu: 16, ramGb: 64, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 504.58 },
  ],
  pricing: {
    asOf: "2026-10-02",
    // gp3, US regions.
    diskPerGbMonthUsd: 0.08,
    // Every public IPv4 is billed, attached or not: $0.005 an hour.
    staticIpMonthlyUsd: 3.65,
    note: "US regions' prices; Europe and Canada run 8-20% more, Asia and Sydney 25-30%, Sao Paulo 60%",
  },
  // The Ubuntu image's own snapshot.
  minDiskGb: 8,
  account: {
    fields: [
      {
        env: "AWS_ACCESS_KEY_ID",
        label: "Access key ID",
        getUrl: "https://console.aws.amazon.com/iam/home#/users",
        getHint: "open foxden, Security credentials, Create access key",
        secret: true,
        ambientCovers: true,
        shape: /^(AKIA|ASIA)[A-Z0-9]{16}$/,
        shapeHint: "an access key ID is 20 capital letters and digits, starting AKIA",
        // ASIA is a temporary key: it works only with its AWS_SESSION_TOKEN, which foxden blanks beside a key it was handed.
        shellOnly: { shape: /^ASIA/, hint: "an ASIA key is temporary and needs its session token: export AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_SESSION_TOKEN in this shell instead" },
      },
      {
        env: "AWS_SECRET_ACCESS_KEY",
        label: "Secret access key",
        getUrl: "https://console.aws.amazon.com/iam/home#/users",
        getHint: "open foxden, Security credentials, Create access key, then Show",
        secret: true,
        ambientCovers: true,
        shape: /^[A-Za-z0-9/+]{40}$/,
        shapeHint: "a secret access key is 40 letters, digits, / and +",
      },
    ],
    // What the provider reads by itself when no key is pasted: the shell's, then the aws CLI's profiles.
    ambient: [
      { label: "AWS_PROFILE or AWS_ACCESS_KEY_ID in this shell", env: ["AWS_PROFILE", "AWS_ACCESS_KEY_ID"] },
      { label: "the aws CLI's sign-in (~/.aws)", files: [".aws/credentials", ".aws/config"] },
    ],
    // The aws CLI v2 (2.37.8: botocore's configprovider, configloader and credentials) and the plugin's SDK
    // (aws-sdk-go-v2 config v1.33.5, under aws-sdk-go-base v2.0.0-beta.73) read the same two files:
    // AWS_CONFIG_FILE and AWS_SHARED_CREDENTIALS_FILE, else ~/.aws/config and ~/.aws/credentials, home being
    // %USERPROFILE% on Windows. The one in use is AWS_PROFILE, else AWS_DEFAULT_PROFILE, else "default". The plugin
    // signs in through every kind of profile by itself (keys, SSO, roles, credential_process, aws login), so a
    // profile is handed over as AWS_PROFILE and nothing is copied out of either file.
    async detect(probe) {
      const env = probe.env;
      const set = (name: string): boolean => (env[name] ?? "") !== "";
      const home = probe.platform === "win32" && set("USERPROFILE") ? env.USERPROFILE!.replace(/\\/g, "/") : probe.home;
      // Each variable replaces its default outright. Terraform runs the plugin in foxden's server directory and the
      // SDK expands no `~`, so a relative path names a file the plugin cannot open: none.
      const fileAt = (variable: string, fallback: string): string => (!set(variable) ? fallback : ABSOLUTE.test(env[variable]!) ? env[variable]! : "");
      const configPath = fileAt("AWS_CONFIG_FILE", home === null ? "" : `${home}/.aws/config`);
      const credentialsPath = fileAt("AWS_SHARED_CREDENTIALS_FILE", home === null ? "" : `${home}/.aws/credentials`);
      const read = async (path: string): Promise<Map<string, Section>> => parseIni(sdkHeaders((path === "" ? null : await probe.read(path)) ?? ""));
      const [config, credentials] = await Promise.all([read(configPath), read(credentialsPath)]);
      const sessions = new Map<string, Section>();
      for (const [section, values] of config) {
        const session = /^sso-session[ \t]+(\S+)$/.exec(section)?.[1];
        if (session !== undefined) sessions.set(session, sdkSection(values));
      }
      const profiles = awsProfiles([
        { path: configPath, sections: config, credentials: false },
        { path: credentialsPath, sections: credentials, credentials: true },
      ]);
      const selected = env.AWS_PROFILE || env.AWS_DEFAULT_PROFILE || "default";
      // Both take the region from the shell before the profile.
      const regionOf = (p: Profile | undefined): { region?: string } => {
        const region = env.AWS_REGION || env.AWS_DEFAULT_REGION || p?.values.region;
        return region ? { region } : {};
      };
      // Keys in the shell, then a web identity there, come before the profile AWS_PROFILE names: the plugin passes a
      // profile to its SDK only from the provider block (aws-sdk-go-base credentials.go:53-67), and the SDK ranks
      // both above it (config resolve_credentials.go:114-125). While either is set it is the one account Terraform
      // can use, and a profile offered beside it would be signed in to as that account instead.
      const keyId = ["AWS_ACCESS_KEY_ID", "AWS_ACCESS_KEY"].find(set);
      const keySecret = ["AWS_SECRET_ACCESS_KEY", "AWS_SECRET_KEY"].find(set);
      const shellKeys = keyId !== undefined && keySecret !== undefined;
      // The SDK still loads the profile the shell selects, and one AWS_PROFILE names that is not there, or one with
      // half a key pair, fails the whole load (config.go:231-236, shared_config.go:1077) and the shell's sign-in with it.
      const selectedLoads = profiles.has(selected) ? !profiles.get(selected)!.broken : !set("AWS_PROFILE");
      if ((shellKeys || set("AWS_WEB_IDENTITY_TOKEN_FILE")) && !selectedLoads) return [];
      if (shellKeys) {
        const label = `the access key in this shell (${keyId} and ${keySecret})`;
        return [{ name: keyId, label, active: true, ambient: true, values: {}, ...regionOf(profiles.get(selected)) }];
      }
      if (set("AWS_WEB_IDENTITY_TOKEN_FILE")) {
        // Without AWS_ROLE_ARN the SDK refuses to load at all (resolve_credentials.go:520), whatever the profile.
        if (!set("AWS_ROLE_ARN")) return [];
        const label = "AWS_ROLE_ARN and AWS_WEB_IDENTITY_TOKEN_FILE in this shell";
        return [{ name: "AWS_WEB_IDENTITY_TOKEN_FILE", label, active: true, ambient: true, values: {}, ...regionOf(profiles.get(selected)) }];
      }
      const machine = { profiles, sessions, container: set("AWS_CONTAINER_CREDENTIALS_RELATIVE_URI") || set("AWS_CONTAINER_CREDENTIALS_FULL_URI") };
      const found: FoundAccount[] = [];
      for (const [name, profile] of profiles) {
        const kind = signIn(name, machine);
        if (kind === null) continue;
        // These two expire by design (hours to days); the aws CLI renews them in the browser.
        const renew = kind === "sso" ? ["aws", "sso", "login", "--profile", name] : kind === "login" ? ["aws", "login", "--profile", name] : null;
        found.push({
          name,
          label: `aws profile "${name}"`,
          where: probe.show(profile.where),
          active: name === selected,
          ambient: true,
          values: {},
          env: { AWS_PROFILE: name },
          ...regionOf(profile),
          ...(renew ? { session: { check: ["aws", "sts", "get-caller-identity", "--profile", name, "--output", "json"], renew } } : {}),
        });
      }
      return found;
    },
    steps: [
      "Sign up at https://signin.aws.amazon.com/signup?request_type=register (an email, a phone and a card) and choose Paid plan when asked: the Free plan refuses every size foxden offers here, and closes the account, server and all, after six months.",
      "Already on the Free plan? Open https://console.aws.amazon.com/billing/home?#/freetier/upgrade and press Upgrade account.",
      "Open https://console.aws.amazon.com/iam/home#/users and press Create user. Name it foxden, leave console access unticked, press Next.",
      "Choose Attach policies directly, type AmazonEC2FullAccess in the search box, tick it, press Next, then Create user.",
      "Click foxden in the list, open the Security credentials tab, and under Access keys press Create access key.",
      "Choose Command Line Interface (CLI), tick the confirmation, press Next, then Create access key.",
      "Copy the Access key (it starts with AKIA), then press Show and copy the Secret access key; AWS shows it once. When foxden asks for each, paste it here.",
    ],
    permissions:
      "AmazonEC2FullAccess on an IAM user made only for foxden (it cannot create users, read S3 or see billing); or a policy of your own with ec2:Describe*, RunInstances, TerminateInstances, CreateTags, ImportKeyPair, DeleteKeyPair, CreateSecurityGroup, DeleteSecurityGroup, AuthorizeSecurityGroupIngress, AuthorizeSecurityGroupEgress, RevokeSecurityGroupIngress, RevokeSecurityGroupEgress, AllocateAddress, AssociateAddress, DisassociateAddress and ReleaseAddress",
    // A profile or a session token left in the shell would otherwise mix with pasted keys.
    conflicts: ["AWS_PROFILE", "AWS_SESSION_TOKEN"],
  },
  prerequisites: [
    "an activated account on the Paid plan: email, phone and card verified (it can take up to a day), and not the Free plan, which runs only a few tiny server types",
    "a vCPU quota at least the server's in that region: Running On-Demand Standard instances, at https://console.aws.amazon.com/servicequotas/home/services/ec2/quotas/L-1216C47A (new accounts can start very low)",
    "the region's default VPC, which every account starts with unless someone deleted it",
    "a free Elastic IP in that region (5 by default)",
  ],
  document: () => ({
    terraform: pinned("aws", aws.terraform),
    provider: {
      aws: {
        region: "${var.region}",
        // On everything made, so a server whose state was lost can still be found in the console.
        default_tags: { tags: { "managed-by": "foxden", "foxden-server": "${var.name}" } },
      },
    },
    data: {
      // STS GetCallerIdentity: it needs no permission and no policy can deny it, so it fails only on a key AWS
      // does not know: at `plan`, before anything is created.
      aws_caller_identity: { this: {} },
      // Canonical publishes a new build about monthly, so the id moves: hence `ami` in ignore_changes.
      aws_ami: {
        ubuntu: {
          most_recent: true,
          owners: [CANONICAL],
          filter: [
            { name: "name", values: ["ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-amd64-server-*"] },
            { name: "architecture", values: ["x86_64"] },
            { name: "virtualization-type", values: ["hvm"] },
          ],
        },
      },
      aws_vpc: { default: { default: true } },
      // Left to itself EC2 can pick a zone that does not offer the type, so the subnet is chosen among those that do.
      aws_ec2_instance_type_offerings: {
        this: { location_type: "availability-zone", filter: [{ name: "instance-type", values: ["${var.instance_type}"] }] },
      },
      aws_subnets: {
        default: {
          filter: [
            { name: "vpc-id", values: ["${data.aws_vpc.default.id}"] },
            { name: "default-for-az", values: ["true"] },
            { name: "availability-zone", values: "${data.aws_ec2_instance_type_offerings.this.locations}" },
          ],
        },
      },
    },
    resource: {
      aws_key_pair: { this: { key_name_prefix: "${var.name}-", public_key: "${trimspace(var.ssh_public_key)}" } },
      aws_security_group: {
        this: {
          // Not the bare name: AWS refuses a group name starting "sg-", and "sg-shop" is a valid server name.
          name_prefix: "foxden-${var.name}-",
          description: "foxden: SSH and the web in, everything out",
          vpc_id: "${data.aws_vpc.default.id}",
          tags: { Name: "${var.name}" },
        },
      },
      // The default VPC has no IPv6, so neither does the server: IPv4 rules only.
      aws_vpc_security_group_ingress_rule: Object.fromEntries(
        Object.entries(INBOUND).map(([rule, port]) => [
          rule,
          { security_group_id: "${aws_security_group.this.id}", description: rule, ip_protocol: "tcp", from_port: port, to_port: port, cidr_ipv4: "0.0.0.0/0" },
        ]),
      ),
      // Terraform strips a new group's allow-all egress; this puts it back.
      aws_vpc_security_group_egress_rule: {
        all: { security_group_id: "${aws_security_group.this.id}", description: "everything", ip_protocol: "-1", cidr_ipv4: "0.0.0.0/0" },
      },
      aws_instance: {
        this: {
          ami: "${data.aws_ami.ubuntu.id}",
          instance_type: "${var.instance_type}",
          subnet_id: "${sort(data.aws_subnets.default.ids)[0]}",
          vpc_security_group_ids: ["${aws_security_group.this.id}"],
          key_name: "${aws_key_pair.this.key_name}",
          // Plain text: the provider base64-encodes it for the API.
          user_data: "${var.user_data}",
          // IMDSv2 only, one hop: a container on Docker's bridge cannot reach the metadata service, so cannot read
          // the user data: and the host key in it.
          metadata_options: { http_endpoint: "enabled", http_tokens: "required", http_put_response_hop_limit: 1 },
          root_block_device: { volume_type: "gp3", volume_size: "${var.disk_gb}", encrypted: true, delete_on_termination: true },
          // AWS's default for t3a, stated so an account default of "standard" cannot throttle the box to its
          // baseline; the m6a types have no credits, and the provider ignores it there.
          credit_specification: { cpu_credits: "unlimited" },
          tags: { Name: "${var.name}" },
          // cloud-init needs the way out from first boot.
          depends_on: ["aws_vpc_security_group_egress_rule.all"],
          // The AMI moves monthly, a new key pair is a new name, and the chosen subnet can shift; each of the four
          // is replace-on-change (user data a stop and start): a later edit must never rebuild the box.
          lifecycle: { ignore_changes: ["ami", "user_data", "key_name", "subnet_id"] },
        },
      },
      aws_eip: {
        this: { domain: "vpc", instance: "${aws_instance.this.id}", tags: { Name: "${var.name}" } },
      },
    },
    output: {
      ipv4: { value: "${aws_eip.this.public_ip}" },
      server_id: { value: "${aws_instance.this.id}" },
    },
  }),
  explain(output) {
    if (/not eligible for Free Tier/i.test(output)) {
      return "this AWS account is on the Free plan, which runs only a few tiny server types; upgrade it at https://console.aws.amazon.com/billing/home?#/freetier/upgrade (Upgrade account), then try again.";
    }
    if (/VcpuLimitExceeded/.test(output)) {
      return "AWS's vCPU limit for this account in that region is below what this server needs. Ask for more at https://console.aws.amazon.com/servicequotas/home/services/ec2/quotas/L-1216C47A (Request increase at account level, region set top right); approval can take hours.";
    }
    if (/PendingVerification/.test(output)) {
      return "AWS is still verifying this new account for that region: it emails when done (usually minutes, up to 4 hours); then run the same command again.";
    }
    if (/OptInRequired|account is currently blocked/i.test(output)) {
      return "AWS will not run servers on this account yet; finish activating it (card and phone verified) or settle any unpaid bill in the Billing console, then try again.";
    }
    if (/AddressLimitExceeded/.test(output)) {
      return "this region already has as many Elastic IPs as AWS allows the account (5 by default); release an unused one in the EC2 console under Elastic IPs, or ask for more in Service Quotas.";
    }
    if (/InsufficientInstanceCapacity/.test(output)) {
      return "AWS has no spare servers of that size in the zone foxden picked right now; try again later, or choose another size or region.";
    }
    if (/no matching EC2 VPC found/i.test(output)) {
      return "this region has no default VPC (the network every AWS account starts with); recreate it in the VPC console under Your VPCs, Actions, Create default VPC, then try again.";
    }
    if (/Invalid index[\s\S]*aws_subnets/.test(output)) {
      return "the region's default VPC has no default subnet in a zone that offers this size; add one in the VPC console under Subnets, Actions, Create default subnet, or choose another region.";
    }
    if (/No valid credential sources found/i.test(output)) {
      return "Terraform found no AWS key it could use: the ~/.aws sign-in on this machine has none (an SSO profile needs `aws sso login` first); set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, or pass --credentials-file.";
    }
    if (/ExpiredToken|token (included in the request )?(is|has) expired/i.test(output)) {
      return "the AWS sign-in on this machine has expired; run `aws sso login` (or renew it the way you made it), or use an access key instead.";
    }
    if (/UnauthorizedOperation/.test(output)) {
      return "AWS accepted the key, but its user may not create servers; attach AmazonEC2FullAccess to it in the IAM console (Users, foxden, Add permissions), then try again.";
    }
    return null;
  },
};
