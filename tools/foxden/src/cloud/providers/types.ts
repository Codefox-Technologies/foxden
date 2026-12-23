/**
 * What `foxden cloud` needs to know about a cloud to rent one server there,
 * as data plus one pure function. A provider is one file beside this one; it
 * owns its catalogue (regions, server types, prices), the words that walk a
 * stranger to a working credential, and the Terraform JSON for one box. It
 * never touches the network, the disk or a process: `create.ts` does, through
 * ports: so every provider is tested by reading what it returns.
 *
 * Prices are estimates read off each provider's public price page on the date
 * in `pricing.asOf`. They are shown as "about $N/month", labelled estimates, and never used
 * for anything but telling a person what they are about to pay for; the cloud
 * bills the operator directly, foxden never sees the invoice.
 */

export const PROVIDER_IDS = ["hetzner", "digitalocean", "linode", "vultr", "scaleway", "aws", "gcp", "azure", "oracle"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export type Continent = "europe" | "north-america" | "south-america" | "asia" | "oceania" | "africa" | "middle-east";

export interface Region {
  /** The provider's own id: `fsn1`, `eu-central-1`, `europe-west3`. */
  id: string;
  /** Plain words, place first: "Germany, Falkenstein". */
  label: string;
  continent: Continent;
  /** What this region costs against the types' listed prices (Singapore at 1.25 is a quarter dearer); 1 when absent. */
  priceFactor?: number;
}

/**
 * How much of its vCPUs a type can actually keep busy. `burstable` runs on CPU
 * credits and falls to a fraction of a core once they are spent (AWS t3a,
 * Azure B, GCP e2-medium); `shared` is a whole vCPU on a host other tenants
 * also use (Hetzner CPX, DigitalOcean Basic); `dedicated` is reserved for you.
 */
type CpuClass = "burstable" | "shared" | "dedicated";

export interface InstanceType {
  /** The provider's own name: `cx32`, `t3.large`, `e2-standard-4`. */
  name: string;
  /** Limited-supply options chosen only by a preset or --type, never a generic fallback. */
  explicitOnly?: boolean;
  vcpu: number;
  ramGb: number;
  /** Read from the provider's family name; a product whose manifest says `sustainedCpu` is never put on `burstable`. */
  cpu: CpuClass;
  /** GB of disk the type comes with; null where the boot disk is sized separately. */
  includedDiskGb: number | null;
  /** On-demand, 730 h (or the provider's monthly cap), USD, at a region with no `priceFactor`. An estimate (see `pricing.asOf`). */
  priceMonthlyUsd: number;
  /** The regions that sell it, where that is not every one the provider lists. */
  regions?: readonly string[];
}

/** One value the operator's account has to supply. */
export interface AccountField {
  /** The variable the provider's own tooling reads (`HCLOUD_TOKEN`, `ARM_SUBSCRIPTION_ID`), so a value
   * already in the shell is simply used, and the same name works in `--credentials-file`. */
  env: string;
  /** What a person calls it: "API token", "Project ID". */
  label: string;
  secret: boolean;
  /** Not asked for when the account found on this machine is one the plugin signs in from by itself. */
  ambientCovers?: boolean;
  /** Optional altogether: the provider has a sensible default (a region-less project, the CLI's default). */
  optional?: boolean;
  /** The most specific page where this credential is made (from the provider's own docs), opened or printed at
   * the prompt. Where the page needs an id foxden cannot know, the closest page, and `getHint` the click left. */
  getUrl?: string;
  /** What is left to do on `getUrl`: "open foxden, Security, API tokens". */
  getHint?: string;
  /** What a valid value looks like; a typo is refused before Terraform spends a minute finding out. */
  shape?: RegExp;
  shapeHint?: string;
  /** Values of this shape work only from the shell, beside a companion foxden does not ask for (an AWS
   * temporary key and its session token), so one pasted, read from a file or saved is refused. */
  shellOnly?: { shape: RegExp; hint: string };
  /** Also handed to Terraform as this variable (a project id, a compartment): a non-secret the
   * resources need, not only the provider block. Never set on a secret. */
  tfVar?: string;
}

/** What `detect` reads this machine through: files and the shell, never the network, never a CLI run. */
export interface DetectProbe {
  /** The home directory; null when there is none. */
  home: string | null;
  /** The shell's environment, for the variables a cloud's CLI reads (`AWS_PROFILE`, `CLOUDSDK_CONFIG`, `APPDATA`). */
  env: Readonly<Record<string, string | undefined>>;
  /** `linux`, `darwin` or `win32`: where each CLI keeps its files differs. */
  platform: string;
  /** Go's `os.UserConfigDir()`, which most of the clouds' CLIs keep their files under; null when it has none. */
  configDir: string | null;
  /** A file's text; null when it is not there, cannot be read, or is too big to be a CLI's config. Never throws. */
  read(path: string): Promise<string | null>;
  exists(path: string): Promise<boolean>;
  /** The names in a directory (gcloud keeps one file per configuration); empty when it is not there. */
  list(dir: string): Promise<string[]>;
  /** `~/…` for a path under home, for a label a person reads. */
  show(path: string): string;
}

/** An account this machine is already signed in to: found in the cloud's own CLI files, or in the shell. */
export interface FoundAccount {
  /** The profile, context or subscription it is: what `--account` names. Unique within the provider. */
  name: string;
  /** What it is, for a person: `doctl context "work"`, `aws profile "prod"`. Never a value. */
  label: string;
  /** The file it was read from, as `probe.show` writes it; absent for one found in the shell. */
  where?: string;
  /** The one that cloud's own CLI would use right now. At most one, and listed first. */
  active: boolean;
  /** Values for the provider's own fields, by their `env` names: a token copied from the CLI's file, a
   * project or subscription ID. Only fields the provider declares, and only values that pass their shape. */
  values: Record<string, string>;
  /** The plugin signs in from this by itself (its CLI's files, its variables), so `ambientCovers` fields are not asked. */
  ambient: boolean;
  /** Non-secret variables that point the plugin at this account rather than another (`AWS_PROFILE=work`). */
  env?: Record<string, string>;
  /** The region that account's CLI defaults to, when it names one the provider lists: the wizard offers it first. */
  region?: string;
  /** A sign-in that expires (an AWS SSO or `aws login` profile): how to test it and how to renew it, as argv for this
   * machine's runner. `cloud create` checks it before Terraform runs and, on a terminal, offers the renewal. */
  session?: {
    check: string[];
    renew: string[];
  };
}

/** A sign-in the operator may already have, which the provider's Terraform reads by itself. */
export interface Ambient {
  /** "the aws CLI's sign-in (~/.aws)". */
  label: string;
  /** Paths under the home directory; any one existing counts. */
  files?: string[];
  /** Variables; any one set counts. */
  env?: string[];
}

/** The variables every provider's document may read, and `terraform.ts` declares and fills. */
export const COMMON_VARIABLES = ["name", "region", "instance_type", "disk_gb", "ssh_public_key", "user_data"] as const;

/** What one box is: the values behind `COMMON_VARIABLES`. */
export interface ServerSpec {
  /** The box's name: a slug, already validated (`workspace.ts`). */
  name: string;
  region: string;
  type: string;
  /** Boot disk, GB: honoured where the provider sizes it separately. */
  diskGb: number;
  /** One OpenSSH public key line. */
  sshPublicKey: string;
  /** `#cloud-config` text, raw: the provider encodes it if its field wants base64. */
  userData: string;
}

/** Terraform's JSON configuration syntax (`*.tf.json`), as a plain object. */
export type TerraformDocument = Record<string, unknown>;

/** A document's `terraform` block: the provider's plugin, pinned, under its local name. */
export function pinned(local: string, plugin: CloudProvider["terraform"]): TerraformDocument {
  return { required_version: ">= 1.5.0", required_providers: { [local]: { ...plugin } } };
}

export interface CloudProvider {
  id: ProviderId;
  /** "Hetzner Cloud". */
  name: string;
  /** One line a stranger can choose by: what it is good at, in plain words. */
  blurb: string;
  /** What to bring, shortest form: "an API token". */
  needs: string;
  /** The account's sign-up page: where a person with no account starts. */
  signUpUrl: string;
  terraform: {
    /** Registry source, `hetznercloud/hcloud`. */
    source: string;
    /** Exact version, pinned: the same files plan the same way next year. */
    version: string;
  };
  regions: readonly Region[];
  /** x86 only (the suite's images are amd64-first), ascending by price. */
  types: readonly InstanceType[];
  pricing: {
    /** ISO date the figures were read. */
    asOf: string;
    /** USD per GB-month of boot disk where it is sized separately; null where the type includes it. */
    diskPerGbMonthUsd: number | null;
    /** USD per month for the stable public address, where it is billed apart from the server. */
    staticIpMonthlyUsd: number;
    /** E.g. "billed in EUR; converted at 1.08". */
    note?: string;
  };
  /** The smallest boot disk the image accepts here. */
  minDiskGb: number;
  account: {
    fields: readonly AccountField[];
    /** The sign-ins the provider's Terraform reads by itself, as a person knows them. Without a `detect`,
     * any of their files or variables being present counts as one found account. */
    ambient: readonly Ambient[];
    /** Every account this machine is already signed in to, the active one first: read from the cloud's own
     * CLI files and the shell, so a person who uses that cloud already is asked for nothing. */
    detect?(probe: DetectProbe): Promise<FoundAccount[]>;
    /** Numbered steps, URLs and button names, ending with the value(s) to paste. */
    steps: readonly string[];
    /** Least privilege that works, in words. */
    permissions: string;
    /** Variables this provider's Terraform would also read, blanked whenever foxden supplies a secret field
     * itself: so an `AWS_PROFILE` left in the shell cannot mix with pasted keys. */
    conflicts?: readonly string[];
  };
  /** Things a fresh account must have before the first apply works (billing on, an API enabled). */
  prerequisites: readonly string[];
  /** First-boot commands this cloud's image needs (cloud-init `runcmd`, each an argv list): what its own image
   * does that the suite cannot live with: Oracle's iptables rejecting 80/443, and nothing `foxden init` does. */
  bootCommands?: ReadonlyArray<ReadonlyArray<string>>;
  /**
   * The Terraform JSON for one box: the same for every box on this provider, so
   * it can be read, diffed and tested as a constant. Everything that varies is a
   * variable: the common six (`COMMON_VARIABLES`: name, region, instance_type,
   * disk_gb, ssh_public_key, user_data) are declared by `terraform.ts`, and the
   * document declares only the `tfVar`s of its own account fields.
   */
  document(): TerraformDocument;
  /** Plain words for a failure Terraform printed, where this provider's errors can be recognised. */
  explain?(output: string): string | null;
}
