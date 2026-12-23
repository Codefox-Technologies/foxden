/**
 * Google Cloud: Compute Engine. Two values make the sign-in: a project ID,
 * and a service account's key file or a gcloud application-default login
 * (which the provider reads by itself). The boot disk is sized apart from the
 * type and billed by the GB, and so is the public address, by the hour.
 *
 * Read from hashicorp/google v8.5.0's docs and source, Google's price pages,
 * and the source of cloud-init and of the guest agent Ubuntu 24.04 ships
 * (20250116.00), on 2026-10-02. What a fresh account trips on: billing must be
 * linked to the project and Compute Engine switched on before anything can be
 * made (the API page's Enable button does both); a company Google account may
 * forbid key files; a free-trial account cannot raise a quota.
 *
 * Two choices that are not the obvious ones. Compute Engine is switched on by
 * the person, not by a `google_project_service` here: that resource reads the
 * project through Cloud Resource Manager on every refresh, an API a new
 * project does not have on, so the create would work and the destroy fail.
 * And Google's guest agent makes new SSH host keys on a server's first boot,
 * after cloud-init has installed the one foxden made: so the user data goes up
 * as two parts, foxden's cloud-init and one file that turns that off.
 */
import { parseIni } from "../detect.ts";
import { type CloudProvider, type DetectProbe, type FoundAccount, pinned } from "./types.ts";

const BOUNDARY = "foxden-gce";

const PROJECT_ID = /^(?:[a-z0-9][a-z0-9.-]*\.[a-z]+:)?[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
// Terraform runs in the server's own directory and expands no ~, so only a full path finds the file.
const KEY_FILE = /^(?:\/|[A-Za-z]:[\\/])[^"'\r\n]*\.json$/;

const ADC = "application_default_credentials.json";
/** The variables the plugin takes a key from before it looks for ADC at all (provider.go), first set wins. */
const KEY_VARIABLES = ["GOOGLE_CREDENTIALS", "GOOGLE_CLOUD_KEYFILE_JSON", "GCLOUD_KEYFILE_JSON"];
/** The plugin's own project variables, first set wins (transport/config.go HandleSDKDefaults). */
const PROJECT_VARIABLES = ["GOOGLE_PROJECT", "GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT", "CLOUDSDK_CORE_PROJECT"];
/** The `type`s golang.org/x/oauth2 v0.36.0 signs in from (google/google.go); any other is an error there. */
const KEY_TYPES = ["service_account", "authorized_user", "external_account", "external_account_authorized_user", "impersonated_service_account", "gdch_service_account"];

/** A credentials file the plugin can sign in from, as JSON; null for anything else. */
function keyJson(text: string | null): Record<string, unknown> | null {
  if (text === null) return null;
  try {
    const json: unknown = JSON.parse(text);
    if (json === null || typeof json !== "object" || !KEY_TYPES.includes((json as { type?: unknown }).type as string)) return null;
    return json as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** What a key variable holds, read as the plugin reads it (verify.PathOrContents): the file at that path, a leading ~
 * being home, else the value itself. */
async function keyIn(probe: DetectProbe, value: string): Promise<Record<string, unknown> | null> {
  const path = probe.home !== null && /^~(?=$|[\\/])/.test(value) ? `${probe.home}${value.slice(1)}` : value;
  return keyJson(await probe.read(path)) ?? keyJson(value);
}

/** The project a key names: a service account's own, or the quota project gcloud wrote into an application-default login. */
function keyProject(json: Record<string, unknown> | null): string | undefined {
  for (const key of ["project_id", "quota_project_id"]) {
    const value = json?.[key];
    if (typeof value === "string" && PROJECT_ID.test(value)) return value;
  }
  return undefined;
}

/**
 * google-guest-agent runs ssh-keygen over every /etc/ssh/ssh_host_*_key on a
 * server's first boot: it starts after network-online.target, so after
 * cloud-init's network stage has written foxden's key: unless
 * [InstanceSetup] set_host_keys is false. It reads that from files only
 * (instance_configs.cfg, .distro, .template; the last wins), never from
 * metadata, so cloud-init writes it in that same stage, before the agent
 * starts. `append` keeps a file the image may already have; `merge_how` keeps
 * any write_files foxden's own part carries.
 */
const KEEP_HOST_KEY = [
  "#cloud-config",
  'merge_how: "dict(recurse_array,no_replace)+list(append)"',
  "write_files:",
  "  - path: /etc/default/instance_configs.cfg.template",
  "    append: true",
  "    content: |",
  // A blank line first: a template without a trailing newline cannot swallow the section header.
  "",
  "      [InstanceSetup]",
  "      set_host_keys = false",
  "",
].join("\n");

/** foxden's cloud-config, then KEEP_HOST_KEY: the multipart form cloud-init reads (MIME-Version in the first 4 KB). */
const USER_DATA = [
  "MIME-Version: 1.0",
  `Content-Type: multipart/mixed; boundary="${BOUNDARY}"`,
  "",
  `--${BOUNDARY}`,
  'Content-Type: text/cloud-config; charset="us-ascii"',
  "",
  "${var.user_data}",
  `--${BOUNDARY}`,
  'Content-Type: text/cloud-config; charset="us-ascii"',
  "",
  KEEP_HOST_KEY,
  `--${BOUNDARY}--`,
  "",
].join("\n");

export const gcp: CloudProvider = {
  id: "gcp",
  name: "Google Cloud",
  blurb: "Google's own cloud: trial credit for new accounts, regions worldwide",
  needs: "a project ID and a key file (or a gcloud sign-in)",
  signUpUrl: "https://cloud.google.com/free",
  terraform: { source: "hashicorp/google", version: "8.5.0" },
  // E2 is sold in all of them; the zone is the region's first that is up (see the document). Each factor is
  // that region's E2 price over us-central1's: the same for every size listed.
  regions: [
    { id: "us-central1", label: "US Central, Iowa", continent: "north-america" },
    { id: "us-east1", label: "US East, South Carolina", continent: "north-america" },
    { id: "us-west1", label: "US West, Oregon", continent: "north-america" },
    { id: "northamerica-northeast1", label: "Canada, Montreal", continent: "north-america", priceFactor: 1.1 },
    { id: "southamerica-east1", label: "Brazil, Sao Paulo", continent: "south-america", priceFactor: 1.59 },
    { id: "europe-west1", label: "Belgium, St. Ghislain", continent: "europe", priceFactor: 1.1 },
    { id: "europe-west2", label: "UK, London", continent: "europe", priceFactor: 1.29 },
    { id: "europe-west3", label: "Germany, Frankfurt", continent: "europe", priceFactor: 1.29 },
    { id: "europe-west4", label: "Netherlands, Eemshaven", continent: "europe", priceFactor: 1.1 },
    { id: "asia-southeast1", label: "Singapore", continent: "asia", priceFactor: 1.23 },
    { id: "asia-northeast1", label: "Japan, Tokyo", continent: "asia", priceFactor: 1.28 },
    { id: "asia-south1", label: "India, Mumbai", continent: "asia", priceFactor: 1.2 },
    { id: "australia-southeast1", label: "Australia, Sydney", continent: "oceania", priceFactor: 1.42 },
  ],
  // E2, the cheapest general-purpose line (Intel or AMD x86). e2-medium is shared-core: two vCPUs that burst,
  // about one sustained. E2 has no sustained-use discount, so 730 h is what is billed.
  types: [
    { name: "e2-medium", vcpu: 2, ramGb: 4, cpu: "burstable", includedDiskGb: null, priceMonthlyUsd: 24.46 },
    { name: "e2-standard-2", vcpu: 2, ramGb: 8, cpu: "shared", includedDiskGb: null, priceMonthlyUsd: 48.92 },
    { name: "e2-standard-4", vcpu: 4, ramGb: 16, cpu: "shared", includedDiskGb: null, priceMonthlyUsd: 97.84 },
    { name: "e2-standard-8", vcpu: 8, ramGb: 32, cpu: "shared", includedDiskGb: null, priceMonthlyUsd: 195.67 },
    { name: "e2-standard-16", vcpu: 16, ramGb: 64, cpu: "shared", includedDiskGb: null, priceMonthlyUsd: 391.35 },
  ],
  pricing: {
    asOf: "2026-10-02",
    // Balanced persistent disk.
    diskPerGbMonthUsd: 0.1,
    // Every external IPv4 in use is billed, $0.005 an hour, static or not.
    staticIpMonthlyUsd: 3.65,
    note: "us-central1 rates, the cheapest; each other region's factor carries its markup (up to about 60%)",
  },
  // The Ubuntu image's own size.
  minDiskGb: 10,
  account: {
    fields: [
      {
        env: "GOOGLE_PROJECT",
        label: "Project ID",
        getUrl: "https://console.cloud.google.com/projectcreate",
        getHint: "create a project, then copy the Project ID shown under its name",
        secret: false,
        shape: PROJECT_ID,
        shapeHint: "a Project ID is 6 to 30 lowercase letters, digits and hyphens, starting with a letter (like foxden-471512), not the project's name or number",
        tfVar: "project_id",
      },
      {
        // A path, not the key: but secret all the same: the value decides which account pays, it is masked in
        // Terraform's output, and when foxden supplies it the variables that would outrank it are blanked.
        env: "GOOGLE_APPLICATION_CREDENTIALS",
        label: "key file path",
        getUrl: "https://console.cloud.google.com/iam-admin/serviceaccounts",
        getHint: "pick your project, click the foxden account, Keys, Add key, Create new key, JSON",
        secret: true,
        ambientCovers: true,
        shape: KEY_FILE,
        shapeHint: "the full path of the key file you downloaded, starting with / (C:\\ on Windows) and ending in .json (no ~ and no quotes)",
      },
    ],
    // The provider prefers a key in these variables to every other sign-in, and falls back to gcloud's login.
    ambient: [
      { label: "a Google key in this shell (GOOGLE_CREDENTIALS)", env: ["GOOGLE_CREDENTIALS", "GOOGLE_CLOUD_KEYFILE_JSON", "GCLOUD_KEYFILE_JSON"] },
      // Where `gcloud auth application-default login` writes it: ~/.config/gcloud, or %APPDATA%\gcloud on Windows.
      {
        label: "gcloud's application-default sign-in (~/.config/gcloud)",
        files: [".config/gcloud/application_default_credentials.json", "AppData/Roaming/gcloud/application_default_credentials.json"],
      },
    ],
    // One account per gcloud configuration that names a project, signed in the one way the plugin would sign in here.
    // gcloud 530.0.0's own source: its directory is CLOUDSDK_CONFIG, else ~/.config/gcloud (a Mac's too) or
    // %APPDATA%\gcloud (core/config.py); the configuration in use is CLOUDSDK_ACTIVE_CONFIG_NAME, else the
    // active_config file, else "default" (named_configs.py); a CLOUDSDK_<SECTION>_<NAME> variable outranks that
    // configuration's file, even set empty (properties.py). The plugin never reads gcloud's own login: it takes a key
    // from its variables, else ADC, which golang.org/x/oauth2 v0.36.0 finds in GOOGLE_APPLICATION_CREDENTIALS, else
    // in $HOME/.config/gcloud (%APPDATA%\gcloud) whatever CLOUDSDK_CONFIG says. No sign-in, no account: the plan would fail.
    async detect(probe) {
      const env = probe.env;
      const slashed = (path: string): string => path.replace(/\\/g, "/").replace(/(.)\/+$/, "$1");
      const win = probe.platform === "win32";
      const gcloud = env.CLOUDSDK_CONFIG
        ? slashed(env.CLOUDSDK_CONFIG)
        : win
          ? `${env.APPDATA ? slashed(env.APPDATA) : env.SystemDrive || "C:"}/gcloud`
          : probe.home === null
            ? null
            : `${probe.home}/.config/gcloud`;
      const wellKnown = win ? (env.APPDATA ? `${slashed(env.APPDATA)}/gcloud/${ADC}` : null) : probe.home === null ? null : `${probe.home}/.config/gcloud/${ADC}`;

      let login: { name: string; label: string; where?: string; ambient: boolean; values: Record<string, string>; project?: string } | null = null;
      const keyVariable = KEY_VARIABLES.find((k) => (env[k] ?? "") !== "");
      // It outranks every other sign-in, so one the plugin cannot read (a key file since deleted) fails the plan
      // whatever else is here: no sign-in, and a login found below is handed over, which makes foxden blank it.
      const key = keyVariable === undefined ? null : await keyIn(probe, env[keyVariable]!);
      const keyPath = env.GOOGLE_APPLICATION_CREDENTIALS ?? "";
      if (keyVariable !== undefined && key !== null) {
        login = { name: keyVariable, label: `a Google key in this shell (${keyVariable})`, ambient: true, values: {}, project: keyProject(key) };
      } else if (keyPath !== "") {
        const project = keyProject(keyJson(await probe.read(keyPath)));
        login = { name: "GOOGLE_APPLICATION_CREDENTIALS", label: "a Google key in this shell (GOOGLE_APPLICATION_CREDENTIALS)", ambient: true, values: {}, project };
      } else {
        // gcloud's application-default login lives in its own directory; one the plugin does not look in is handed
        // over as the key file, which ADC reads first. Windows' paths differ in case and are still the same file.
        const own = gcloud === null ? null : `${gcloud}/${ADC}`;
        const fold = (path: string | null): string | null => (win ? (path?.toLowerCase() ?? null) : path);
        const ownKey = own !== null && fold(own) !== fold(wellKnown) && KEY_FILE.test(own) ? keyJson(await probe.read(own)) : null;
        const label = "gcloud's application-default sign-in";
        if (own !== null && ownKey !== null) {
          login = { name: "application-default", label, where: probe.show(own), ambient: false, values: { GOOGLE_APPLICATION_CREDENTIALS: own }, project: keyProject(ownKey) };
        } else if (wellKnown !== null) {
          const adc = keyJson(await probe.read(wellKnown));
          const handOver = keyVariable !== undefined;
          if (adc !== null && (!handOver || KEY_FILE.test(wellKnown))) {
            const values: Record<string, string> = handOver ? { GOOGLE_APPLICATION_CREDENTIALS: wellKnown } : {};
            login = { name: "application-default", label, where: probe.show(wellKnown), ambient: !handOver, values, project: keyProject(adc) };
          }
        }
      }
      if (login === null) return [];

      const found: FoundAccount[] = [];
      // foxden reads GOOGLE_PROJECT as its own field before any account's: set, it is the project whichever
      // configuration is picked, so none is offered under a project it would not rent in.
      if (gcloud !== null && (env.GOOGLE_PROJECT ?? "") === "") {
        const pointer = (await probe.read(`${gcloud}/active_config`))?.trim() ?? "";
        // NONE is gcloud's "no configuration at all"; anything else that is not a name is ignored, as gcloud does.
        const current = env.CLOUDSDK_ACTIVE_CONFIG_NAME || (/^[a-z][-a-z0-9]*$/.test(pointer) || pointer === "NONE" ? pointer : "default");
        const names = (await probe.list(`${gcloud}/configurations`)).flatMap((f) => /^config_([a-z][-a-z0-9]*)$/.exec(f)?.[1] ?? []).sort();
        for (const name of names) {
          const path = `${gcloud}/configurations/config_${name}`;
          const ini = parseIni((await probe.read(path)) ?? "");
          const active = name === current;
          const property = (section: string, key: string): string | undefined => {
            const shell = active ? env[`CLOUDSDK_${section.toUpperCase()}_${key.toUpperCase()}`] : undefined;
            return shell !== undefined ? shell : ini.get(section)?.[key];
          };
          const project = property("core", "project");
          if (project === undefined || !PROJECT_ID.test(project)) continue;
          // gcloud keeps a zone more often than a region; a zone is its region and a letter.
          const region = property("compute", "region") || property("compute", "zone")?.replace(/-[a-z]$/, "");
          found.push({
            name,
            label: `gcloud configuration "${name}", project ${project}`,
            where: probe.show(path),
            active,
            ambient: login.ambient,
            values: { ...login.values, GOOGLE_PROJECT: project },
            ...(region ? { region } : {}),
          });
        }
      }
      if (found.length > 0) return found;

      // No configuration names a project: the sign-in alone, with the project the plugin itself would take from the
      // shell, else the one its key names. GOOGLE_PROJECT is foxden's own field, and is already read as that.
      const named = PROJECT_VARIABLES.find((k) => (env[k] ?? "") !== "");
      const project = named === "GOOGLE_PROJECT" ? undefined : named !== undefined && PROJECT_ID.test(env[named]!) ? env[named] : login.project;
      return [
        {
          name: login.name,
          label: project ? `${login.label}, project ${project}` : login.label,
          ...(login.where !== undefined ? { where: login.where } : {}),
          active: true,
          ambient: login.ambient,
          values: { ...login.values, ...(project ? { GOOGLE_PROJECT: project } : {}) },
        },
      ];
    },
    steps: [
      "Sign in at https://console.cloud.google.com with a Google account and accept the terms. A new account is offered free-trial credit at https://cloud.google.com/free (it still asks for a card).",
      "Open https://console.cloud.google.com/projectcreate, type a name such as foxden, press Create, and note the Project ID shown under the name (like foxden-471512, not the name or the number).",
      "Open https://console.cloud.google.com/apis/library/compute.googleapis.com with that project picked at the top, press Enable, and link a billing account when it asks; wait until it has finished.",
      "Open https://console.cloud.google.com/iam-admin/serviceaccounts/create, name it foxden, press Create and continue, pick the role Compute Admin, press Continue, then Done.",
      "Click the new foxden account, open the Keys tab, press Add key, then Create new key, choose JSON and press Create. A .json file downloads: keep it where it is (foxden needs it again to delete the server) and private, like a password.",
      "If step 5 says key creation is disabled (a company account), install gcloud from https://cloud.google.com/sdk/docs/install and run gcloud auth application-default login instead; foxden then asks only for the Project ID.",
      "Paste the Project ID when asked; then copy the key file's full path (like /home/you/Downloads/foxden-471512-0a1b2c3d4e5f.json) and paste it here.",
    ],
    permissions:
      "the role Compute Admin on the project, or the narrower three together: Compute Instance Admin (v1), Compute Network Admin and Compute Security Admin. Nothing else: the server runs with no Google service account, so Service Account User is not needed. A gcloud sign-in as the project's Owner or Editor already has it all",
    // The last three bill API calls to another project, where foxden's service account may do nothing.
    conflicts: [
      "GOOGLE_CREDENTIALS",
      "GOOGLE_CLOUD_KEYFILE_JSON",
      "GCLOUD_KEYFILE_JSON",
      "GOOGLE_OAUTH_ACCESS_TOKEN",
      "GOOGLE_IMPERSONATE_SERVICE_ACCOUNT",
      "USER_PROJECT_OVERRIDE",
      "GOOGLE_BILLING_PROJECT",
      "GOOGLE_CLOUD_QUOTA_PROJECT",
    ],
  },
  prerequisites: [
    "a billing account with a card, linked to the project (free-trial credit counts); Compute Engine cannot be switched on without one",
    "Compute Engine switched on in the project (step 3); foxden does not switch it on, so a project without it fails at plan, before anything is made",
    "quota in the region for the type's vCPUs, one external IP address and one network (new projects have a little; a free-trial account cannot ask for more)",
    "on a company Google account, no organization policy against key files or public IP addresses on servers (or use the gcloud sign-in, or ask its admin)",
  ],
  document: () => ({
    terraform: pinned("google", gcp.terraform),
    // The key, or gcloud's login, comes from the environment; only the project is named.
    provider: { google: { project: "${var.project_id}" } },
    variable: {
      project_id: { type: "string", description: "The project the server is made in: its ID, not its name or number." },
    },
    data: {
      // A read the plan must make, and the zone the server goes in: a wrong key, a wrong project ID, Compute Engine
      // not switched on or a missing role each fail here, at `plan`, before anything is created. Sorted by name;
      // europe-west1 and us-east1 have no "-a".
      google_compute_zones: { this: { region: "${var.region}", status: "UP" } },
    },
    resource: {
      // Its own network rather than `default`, which a project may not have and which opens RDP and ICMP to every
      // server on it. A new network denies everything in and allows everything out until a rule says otherwise:
      // so no outbound rule. No IPv6 either: an auto-mode network's subnets are IPv4 only.
      google_compute_network: { this: { name: "${var.name}-net", auto_create_subnetworks: true } },
      google_compute_firewall: {
        this: {
          name: "${var.name}-fw",
          network: "${google_compute_network.this.self_link}",
          direction: "INGRESS",
          source_ranges: ["0.0.0.0/0"],
          allow: [{ protocol: "tcp", ports: ["22", "80", "443"] }],
        },
      },
      google_compute_address: { this: { name: "${var.name}-ip", region: "${var.region}" } },
      google_compute_instance: {
        this: {
          name: "${var.name}",
          machine_type: "${var.instance_type}",
          zone: "${data.google_compute_zones.this.names[0]}",
          boot_disk: {
            initialize_params: { image: "ubuntu-os-cloud/ubuntu-2404-lts-amd64", size: "${var.disk_gb}", type: "pd-balanced" },
          },
          network_interface: [
            { network: "${google_compute_network.this.self_link}", access_config: [{ nat_ip: "${google_compute_address.this.address}" }] },
          ],
          metadata: {
            "user-data": USER_DATA,
            // Compute Engine's own place for a login key: the guest agent adds it to `deploy` beside cloud-init's copy.
            "ssh-keys": "deploy:${trimspace(var.ssh_public_key)}",
            // A project with OS Login on ignores ssh-keys and replaces key logins; this server opts out.
            "enable-oslogin": "FALSE",
          },
          // boot_disk (image, size) and zone are replace-on-change, and the zone follows a read that can move;
          // metadata is cloud-init and the login key, first boot only. A later apply must never rebuild the box.
          lifecycle: { ignore_changes: ["metadata", "boot_disk", "zone"] },
        },
      },
    },
    output: {
      ipv4: { value: "${google_compute_address.this.address}" },
      server_id: { value: "${google_compute_instance.this.instance_id}" },
    },
  }),
  // Most of Google's refusals are a 403, which the shared words would call a missing permission.
  explain(output) {
    if (/SERVICE_DISABLED|Compute Engine API has not been used/i.test(output)) {
      return "Compute Engine is not switched on in this project yet. Open https://console.cloud.google.com/apis/library/compute.googleapis.com, check the project at the top, press Enable, wait a minute, and run the same command again.";
    }
    if (/BILLING_DISABLED|requires billing to be enabled/i.test(output)) {
      return "This project has no working billing account. Link one at https://console.cloud.google.com/billing/linkedaccount (free-trial credit counts), then try again.";
    }
    if (/credentials[^\n]*(no such file or directory|cannot find the (file|path) specified)/i.test(output)) {
      return "There is no key file at the path foxden was given. Paste the full path of the downloaded .json file again, and leave the file where it is.";
    }
    if (/could not find default credentials|No credentials loaded/i.test(output)) {
      return "No Google sign-in was found. Give foxden the key file's full path (GOOGLE_APPLICATION_CREDENTIALS), or run gcloud auth application-default login.";
    }
    if (/invalid_grant|invalid_rapt|Token has been expired or revoked|Invalid JWT Signature/i.test(output)) {
      return "Google refused the sign-in: the key was deleted, or the gcloud login has expired. Make a new key, or run gcloud auth application-default login again.";
    }
    const quota = /Quota '([A-Z0-9_]+)' exceeded/.exec(output);
    if (quota || /QUOTA_EXCEEDED|quotaExceeded/.test(output)) {
      return `Google's quota${quota ? ` ${quota[1]}` : ""} is used up for this project. Pick a smaller type or another region, or ask for more at https://console.cloud.google.com/iam-admin/quotas (a free-trial account cannot).`;
    }
    if (/ZONE_RESOURCE_POOL_EXHAUSTED|does not have enough resources available/i.test(output)) {
      return "Google has no room for this type in that region right now. Try again later, or pick another region.";
    }
    if (/vmExternalIpAccess/.test(output)) {
      return "An organization policy on this project forbids public IP addresses on servers (constraints/compute.vmExternalIpAccess). Use a project outside the organization, or ask its admin.";
    }
    if (/Failed to find project|resource 'projects\/[^'/]+' was not found|Permission denied on resource project|CONSUMER_INVALID/i.test(output)) {
      return "No project with that ID can be reached with this sign-in. Check the Project ID (like foxden-471512, not the project's name or number).";
    }
    if (/Required '[a-z]+\.[A-Za-z]+\.[A-Za-z]+' permission/.test(output)) {
      return "The account foxden signs in as lacks a role on this project. Give it Compute Admin at https://console.cloud.google.com/iam-admin/iam, then try again.";
    }
    return null;
  },
};
