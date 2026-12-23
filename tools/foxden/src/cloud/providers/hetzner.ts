/**
 * Hetzner Cloud: a German host's servers, in Germany, Finland, the US and
 * Singapore. A token is the whole sign-in and reaches one project only, the
 * disk comes with the server type (it cannot be chosen apart from it), and the
 * public IPv4 is billed apart from the server.
 *
 * Three x86 lines, each listed only where Hetzner sells it. Shared AMD vCPUs:
 * cpx22-62 in nbg1, hel1 and sin, about half the price of dedicated ones, and
 * the older cpx21-51 in ash and hil, about a quarter under them: Hetzner
 * stopped selling those in Europe and Singapore and sells
 * nothing newer in the US. Dedicated AMD vCPUs, ccx13-43, in every location
 * listed. cpx11/cpx12 (2 GB) are too small. The cost-optimized CX line
 * (cx23-53) is explicit-only: Arctic presets or --type select it. Live
 * availability is checked before provisioning; no silent replacement purchase.
 * Hetzner's pages list none of these in Falkenstein (fsn1), so it is left out.
 *
 * Read from hetznercloud/hcloud v1.69.0's docs and schema, Hetzner's price
 * table, its product pages (hetzner.com/cloud/regular-performance,
 * /general-purpose, /cost-optimized), its price API (website-price-api.hetzner.com)
 * and the Cloud API changelog, on 2026-10-02. What a fresh
 * account trips on: Hetzner's identity check (an ID document or a card
 * prepayment) before the first server, a token made Read-only, and limits on
 * servers and dedicated vCPUs that are raised only after a month and a paid
 * invoice. Ports 25 and 465 are blocked outbound for new accounts: the suite
 * sends mail over HTTP (Resend), so that costs nothing here.
 */
import { type CloudProvider, type FoundAccount, pinned } from "./types.ts";

const ALL = ["0.0.0.0/0", "::/0"];

/** The API a Hetzner Cloud token is made for (hcloud-go v2.49.0, hcloud/client.go `Endpoint`). */
const API = "https://api.hetzner.cloud/v1";

interface CliContext {
  name: string | null;
  token: string | null;
  endpoint: string | null;
}

/**
 * What foxden reads of the hcloud CLI's cli.toml, as BurntSushi/toml writes it (two-space indents, basic
 * strings) or a person edits it (literal strings, comments): `active_context`, each `[[contexts]]` entry's
 * `name` and `token`, and the `endpoint` preference, the file's own `[preferences]` or a context's. Every other
 * key and table (`[contexts.preferences.sort]`, arrays) is skipped. A key foxden reads said twice in one table,
 * or not a string, is a file hcloud itself refuses to load, so it is null here too.
 */
function readCliToml(text: string): { active: string | null; endpoint: string | null; contexts: CliContext[] } | null {
  let active: string | null = null;
  let endpoint: string | null = null;
  const contexts: CliContext[] = [];
  let table: "top" | "preferences" | "context" | "context preferences" | "other" = "top";
  let seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const header = /^(?:\[\[([^[\]]+)\]\]|\[([^[\]]+)\])\s*(?:#.*)?$/.exec(line);
    if (header) {
      const array = header[1] !== undefined;
      const path = (header[1] ?? header[2])!.split(".").map((k) => k.trim()).join(".");
      seen = new Set();
      if (array && path === "contexts") {
        contexts.push({ name: null, token: null, endpoint: null });
        table = "context";
      } else if (!array && path === "preferences") table = "preferences";
      else if (!array && path === "contexts.preferences" && contexts.length > 0) table = "context preferences";
      else table = "other";
      continue;
    }
    const pair = /^([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line);
    if (!pair) continue;
    const key = pair[1]!;
    const wanted =
      table === "top" ? key === "active_context" : table === "context" ? key === "name" || key === "token" : table !== "other" && key === "endpoint";
    if (!wanted) continue;
    if (seen.has(key)) return null;
    seen.add(key);
    const value = tomlString(pair[2]!);
    if (key === "endpoint") {
      // A preference may hold anything; one that is not a string is not the API's address either.
      if (table === "preferences") endpoint = value ?? pair[2]!;
      else contexts.at(-1)!.endpoint = value ?? pair[2]!;
      continue;
    }
    if (value === null) return null;
    if (key === "active_context") active = value;
    else if (key === "name") contexts.at(-1)!.name = value;
    else contexts.at(-1)!.token = value;
  }
  return { active, endpoint, contexts };
}

// BurntSushi/toml v1.6.0 (parse.go replaceEscapes) also takes TOML 1.1's \e and \xHH.
const ESCAPES: Record<string, string> = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", e: "\x1b", '"': '"', "\\": "\\" };

/** A TOML string on one line, basic ("…", its escapes decoded) or literal ('…'), then at most a comment; else null. */
function tomlString(raw: string): string | null {
  const literal = /^'([^']*)'\s*(?:#.*)?$/.exec(raw);
  if (literal) return literal[1]!;
  const basic = /^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/.exec(raw);
  if (!basic) return null;
  let ok = true;
  const value = basic[1]!.replace(/\\(x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|.)/g, (_, escape: string) => {
    if (escape.length === 1) {
      ok &&= escape in ESCAPES;
      return ESCAPES[escape] ?? "";
    }
    const code = Number.parseInt(escape.slice(1), 16);
    ok &&= code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
    return ok ? String.fromCodePoint(code) : "";
  });
  return ok ? value : null;
}

/** Where each shared line is sold (the cards' "Available Locations" on hetzner.com/cloud/regular-performance). */
const EU_AND_SINGAPORE = ["nbg1", "hel1", "sin"] as const;
const US = ["ash", "hil"] as const;

export const hetzner: CloudProvider = {
  id: "hetzner",
  name: "Hetzner Cloud",
  blurb: "shared- or dedicated-CPU servers from a German host: EU, US, Singapore",
  needs: "an API token",
  signUpUrl: "https://accounts.hetzner.com/signUp",
  terraform: { source: "hetznercloud/hcloud", version: "1.69.0" },
  // Hetzner prices by location (website-price-api.hetzner.com, CLOUD_115-118 and CLOUD_124-131,
  // 2026-10-02). Against nbg1/hel1, CCX13-43 cost 1.0-1.8% more in ash/hil; in sin, CPX22-62 cost
  // 32.7-38.1% more and CCX13-43 23.5-26.4% more. One factor per region, so sin's 1.35 is the shared
  // line's: what most operators there are put on, within about 2%, and over-states CCX there by
  // 7-9%: an estimate that errs high, never one that under-states the bill.
  regions: [
    { id: "nbg1", label: "Germany, Nuremberg", continent: "europe" },
    { id: "hel1", label: "Finland, Helsinki", continent: "europe" },
    { id: "ash", label: "US East, Ashburn, Virginia", continent: "north-america", priceFactor: 1.01 },
    { id: "hil", label: "US West, Hillsboro, Oregon", continent: "north-america", priceFactor: 1.01 },
    { id: "sin", label: "Singapore", continent: "asia", priceFactor: 1.35 },
  ],
  // Hetzner's own USD list, before the IPv4. A line sold in nbg1/hel1 is listed at its price there,
  // the cheapest, and each region's priceFactor carries the rest; the US-only line is listed at its
  // ash/hil price itself, which ash/hil's 1.01 then over-states by 1%.
  //
  // CPX is shared vCPUs: burstable, on cores the host shares with other customers' servers. Hetzner
  // sells it for "low to medium CPU usage", work that does not need "maximum computing power on a
  // permanent basis": a product's web app and database. Arctic's meeting bot runs a headless browser
  // for the length of a meeting, which a busy neighbour can slow; CCX, dedicated AMD vCPUs, stays on
  // the list as the bigger, steadier choice (`--type ccx13`).
  types: [
    // Intel or AMD x86-64, limited supply. Prices checked.
    { name: "cx23", vcpu: 2, ramGb: 4, cpu: "shared", includedDiskGb: 40, priceMonthlyUsd: 6.49, regions: ["nbg1", "hel1"], explicitOnly: true },
    { name: "cx33", vcpu: 4, ramGb: 8, cpu: "shared", includedDiskGb: 80, priceMonthlyUsd: 9.99, regions: ["nbg1", "hel1"], explicitOnly: true },
    { name: "cx43", vcpu: 8, ramGb: 16, cpu: "shared", includedDiskGb: 160, priceMonthlyUsd: 18.49, regions: ["nbg1", "hel1"], explicitOnly: true },
    { name: "cpx22", vcpu: 2, ramGb: 4, cpu: "shared", includedDiskGb: 80, priceMonthlyUsd: 22.99, regions: EU_AND_SINGAPORE },
    { name: "cx53", vcpu: 16, ramGb: 32, cpu: "shared", includedDiskGb: 320, priceMonthlyUsd: 34.99, regions: ["nbg1", "hel1"], explicitOnly: true },
    { name: "cpx21", vcpu: 3, ramGb: 4, cpu: "shared", includedDiskGb: 80, priceMonthlyUsd: 37.49, regions: US },
    { name: "cpx32", vcpu: 4, ramGb: 8, cpu: "shared", includedDiskGb: 160, priceMonthlyUsd: 41.99, regions: EU_AND_SINGAPORE },
    { name: "ccx13", vcpu: 2, ramGb: 8, cpu: "dedicated", includedDiskGb: 80, priceMonthlyUsd: 50.49 },
    { name: "cpx31", vcpu: 4, ramGb: 8, cpu: "shared", includedDiskGb: 160, priceMonthlyUsd: 73.49, regions: US },
    { name: "cpx42", vcpu: 8, ramGb: 16, cpu: "shared", includedDiskGb: 320, priceMonthlyUsd: 81.99, regions: EU_AND_SINGAPORE },
    { name: "ccx23", vcpu: 4, ramGb: 16, cpu: "dedicated", includedDiskGb: 160, priceMonthlyUsd: 101.49 },
    { name: "cpx52", vcpu: 12, ramGb: 24, cpu: "shared", includedDiskGb: 480, priceMonthlyUsd: 118.99, regions: EU_AND_SINGAPORE },
    { name: "cpx41", vcpu: 8, ramGb: 16, cpu: "shared", includedDiskGb: 240, priceMonthlyUsd: 141.49, regions: US },
    { name: "cpx62", vcpu: 16, ramGb: 32, cpu: "shared", includedDiskGb: 640, priceMonthlyUsd: 152.99, regions: EU_AND_SINGAPORE },
    { name: "ccx33", vcpu: 8, ramGb: 32, cpu: "dedicated", includedDiskGb: 240, priceMonthlyUsd: 162.99 },
    { name: "cpx51", vcpu: 16, ramGb: 32, cpu: "shared", includedDiskGb: 360, priceMonthlyUsd: 279.49, regions: US },
    { name: "ccx43", vcpu: 16, ramGb: 64, cpu: "dedicated", includedDiskGb: 360, priceMonthlyUsd: 325.49 },
  ],
  pricing: {
    asOf: "2026-10-21",
    diskPerGbMonthUsd: null,
    // A Primary IPv4 is billed by itself (EUR 0.50, or $0.60, a month); IPv6 is free.
    staticIpMonthlyUsd: 0.6,
    note: "Published USD estimates before VAT; IPv4 is added separately. Backups, extra storage and external AI are not included.",
  },
  minDiskGb: 0,
  account: {
    fields: [
      {
        env: "HCLOUD_TOKEN",
        label: "API token",
        getUrl: "https://console.hetzner.com/",
        getHint: "open your foxden project, then Security, API tokens, Generate API token",
        secret: true,
        // The provider refuses anything but 64 characters; Hetzner's own example token is letters and digits.
        shape: /^[A-Za-z0-9]{64}$/,
        shapeHint: "a Hetzner Cloud API token is 64 letters and digits",
      },
    ],
    // The provider reads HCLOUD_TOKEN and nothing else; the hcloud CLI's own config is not read.
    ambient: [],
    // hcloud CLI v1.69.0 (internal/state/config): its file is HCLOUD_CONFIG, else cli.toml in %APPDATA%\hcloud on
    // Windows and in the home directory's .config/hcloud everywhere else, a Mac included (not Go's user config
    // dir, so XDG_CONFIG_HOME plays no part). The context is HCLOUD_CONTEXT, else the file's `active_context`,
    // matched exactly; HCLOUD_TOKEN in the shell outranks every context's token, as HCLOUD_ENDPOINT does every
    // `endpoint` preference, and an empty variable is unset (viper). The plugin (1.69.0, hcloud/plugin_provider.go)
    // never reads that file, so a context's token is handed over as HCLOUD_TOKEN.
    async detect(probe) {
      const path =
        probe.env.HCLOUD_CONFIG ||
        (probe.platform === "win32" ? probe.configDir && `${probe.configDir}/hcloud/cli.toml` : probe.home && `${probe.home}/.config/hcloud/cli.toml`);
      const text = path ? await probe.read(path) : null;
      const config = text === null ? null : readCliToml(text);
      if (!path || config === null) return [];
      const current = probe.env.HCLOUD_CONTEXT || config.active;
      const shell = (probe.env.HCLOUD_TOKEN ?? "") !== "";
      const found: FoundAccount[] = [];
      for (const { name, token, endpoint } of config.contexts) {
        // The shell's HCLOUD_ENDPOINT outranks a context's own `endpoint`, which outranks the file's; one naming
        // another API holds a token for that API, and foxden only ever talks to Hetzner's (it blanks
        // HCLOUD_ENDPOINT when it hands a token over).
        const api = probe.env.HCLOUD_ENDPOINT || (endpoint ?? config.endpoint);
        if (!name || !token || (api && api.replace(/\/+$/, "") !== API)) continue;
        found.push({
          name,
          label: `hcloud context "${name}"`,
          where: probe.show(path),
          active: !shell && name === current,
          ambient: false,
          values: { HCLOUD_TOKEN: token },
        });
      }
      return found;
    },
    steps: [
      "Sign up at https://accounts.hetzner.com/signUp with your real name and address (not over a VPN), and confirm the email it sends.",
      "If Hetzner asks to verify the account, upload an ID document or make the card prepayment it offers. No server can be made until it is accepted.",
      "Open https://console.hetzner.com, press New project, name it foxden and open it. The token will reach this project and nothing else.",
      "In the project, choose Security in the left menu, then the API tokens tab, then Generate API token.",
      "Describe it as foxden, choose Read & Write (a Read token cannot create the server), and press Generate API token.",
      "Copy the token (64 letters and digits, shown once) and paste it here.",
    ],
    permissions:
      "Read & Write, on a project made for foxden alone: Hetzner tokens have no finer scopes, and a token reaches only the project it was made in",
    // Endpoint overrides the provider honours: one left in the shell would send a pasted token elsewhere.
    conflicts: ["HCLOUD_ENDPOINT", "HETZNER_ENDPOINT"],
  },
  prerequisites: [
    "a payment method on the account, and Hetzner's identity check passed (it may ask for an ID document or a card prepayment)",
    "a project in the Hetzner Console to make the token in; everything foxden makes lands there",
    "room under the project's limits for one more server and a Primary IPv4 (and, for a dedicated-CPU size, its 2 to 16 dedicated vCPUs); new accounts start small and can ask for more only after a month and a paid invoice",
  ],
  document: () => ({
    terraform: pinned("hcloud", hetzner.terraform),
    provider: { hcloud: {} },
    data: {
      // The cheapest authenticated read there is (every API call needs the token, /locations included),
      // so a wrong token fails at `plan`: before anything is created.
      hcloud_locations: { this: {} },
    },
    resource: {
      // The API refuses a key with leading whitespace, and takes each key once per project.
      hcloud_ssh_key: { this: { name: "${var.name}", public_key: "${trimspace(var.ssh_public_key)}" } },
      hcloud_firewall: {
        this: {
          name: "${var.name}-fw",
          rule: ["22", "80", "443"].map((port) => ({ direction: "in", protocol: "tcp", port, source_ips: ALL })),
          // No `out` rule on purpose: with none, Hetzner accepts all outbound traffic; adding one denies the rest.
        },
      },
      // Made apart from the server, and kept when it goes, so the address outlives a rebuild.
      hcloud_primary_ip: {
        this: { name: "${var.name}-ipv4", type: "ipv4", location: "${var.region}", auto_delete: false },
      },
      hcloud_server: {
        this: {
          name: "${var.name}",
          location: "${var.region}",
          server_type: "${var.instance_type}",
          image: "ubuntu-24.04",
          ssh_keys: ["${hcloud_ssh_key.this.id}"],
          firewall_ids: ["${hcloud_firewall.this.id}"],
          // Plain text, not base64: the API takes cloud-init as it is (32 KiB at most).
          user_data: "${var.user_data}",
          public_net: [{ ipv4_enabled: true, ipv4: "${hcloud_primary_ip.this.id}", ipv6_enabled: true }],
          // All three are replace-on-change: a later edit must never rebuild the box and lose its data.
          // `location` is too, but it moves only with the region, which a resume refuses to change.
          lifecycle: { ignore_changes: ["user_data", "ssh_keys", "image"] },
        },
      },
    },
    output: {
      ipv4: { value: "${hcloud_primary_ip.this.ip_address}" },
      server_id: { value: "${hcloud_server.this.id}" },
    },
  }),
  // The API's error code is in every message the provider prints: "<message> (<code>[, <correlation id>])".
  explain(output) {
    if (/resource_unavailable|placement_error|unsupported location for server type/i.test(output)) {
      return "Hetzner has no server of that size free in that location right now. Try another location or size, or try again later.";
    }
    if (/resource_limit_exceeded/i.test(output)) {
      return "this Hetzner project is at a limit (servers, dedicated vCPUs or Primary IPs): see Limits in the Hetzner Console; more can be asked for once the account is a month old with a paid invoice, or pick a smaller size.";
    }
    if (/fingerprint already exists/i.test(output)) {
      return "that SSH key is already in this Hetzner project, which takes each key once; leave out --ssh-key so foxden makes one for this server, or delete the old key under Security, SSH keys.";
    }
    if (/uniqueness_error/i.test(output)) {
      return "this Hetzner project already has a server, firewall, SSH key or Primary IP by that name; choose another name, or delete the old one in the Hetzner Console.";
    }
    if (/\(forbidden[,)]/i.test(output)) {
      return "Hetzner accepted the token but it cannot create anything: it is Read-only; generate one with Read & Write under Security, API tokens, and paste that.";
    }
    return null;
  },
};
