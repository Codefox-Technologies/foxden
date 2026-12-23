/**
 * Vultr: Cloud Compute. A key is the whole sign-in, each type is billed by
 * the hour up to a monthly cap, and the disk comes with the type (it cannot be
 * chosen apart from it), so a bigger disk is a bigger type.
 *
 * Read from vultr/vultr v2.32.0's docs and schema, and Vultr's public plans,
 * regions and stock API, on 2026-10-02. What a fresh account trips on: a card
 * must be linked (or, by PayPal and the rest, a deposit paid) before any
 * server, the key's Access Control list must allow the machine running
 * Terraform (every call from anywhere else is a 401), and a new account's cap
 * on servers and monthly cost. Vultr's vendor data upgrades every package in
 * cloud-init's final stage, after SSH answers but before boot-finished, so a
 * Vultr box is ready a few minutes later than most. Outbound SMTP (25) is
 * blocked on every account until a ticket lifts it: the suite sends mail over
 * HTTP (Resend), so that costs nothing here.
 */
import { parse } from "yaml";
import { type CloudProvider, type FoundAccount, pinned } from "./types.ts";

/** "Ubuntu 24.04 LTS x64", read off GET /v2/os. */
const UBUNTU_2404 = 2284;

/** "Anywhere" in a Vultr rule is the zero address with a zero-bit subnet. */
const ANYWHERE = { v4: "0.0.0.0", v6: "::" } as const;

/** One rule per port and address family: tcp_22_v4, tcp_22_v6, … */
const INBOUND = Object.fromEntries(
  ["22", "80", "443"].flatMap((port) =>
    (["v4", "v6"] as const).map((ip) => [
      `tcp_${port}_${ip}`,
      { firewall_group_id: "${vultr_firewall_group.this.id}", protocol: "tcp", ip_type: ip, subnet: ANYWHERE[ip], subnet_size: 0, port },
    ]),
  ),
);

export const vultr: CloudProvider = {
  id: "vultr",
  name: "Vultr",
  blurb: "low prices billed by the hour, in fourteen cities on five continents",
  needs: "an API key",
  signUpUrl: "https://www.vultr.com/register/",
  terraform: { source: "vultr/vultr", version: "2.32.0" },
  // Every type below was in stock in every region here on 2026-10-02 (GET /v2/regions/{id}/availability).
  // New Jersey and London are left out because the two largest types were sold out there; Sao Paulo has none.
  regions: [
    { id: "atl", label: "US East, Atlanta", continent: "north-america" },
    { id: "ord", label: "US Central, Chicago", continent: "north-america" },
    { id: "dfw", label: "US South, Dallas", continent: "north-america" },
    { id: "sjc", label: "US West, Silicon Valley", continent: "north-america" },
    { id: "yto", label: "Canada, Toronto", continent: "north-america" },
    { id: "man", label: "UK, Manchester", continent: "europe" },
    { id: "ams", label: "Netherlands, Amsterdam", continent: "europe" },
    { id: "fra", label: "Germany, Frankfurt", continent: "europe" },
    { id: "cdg", label: "France, Paris", continent: "europe" },
    { id: "sgp", label: "Singapore", continent: "asia" },
    { id: "nrt", label: "Japan, Tokyo", continent: "asia" },
    { id: "bom", label: "India, Mumbai", continent: "asia" },
    { id: "syd", label: "Australia, Sydney", continent: "oceania" },
    { id: "scl", label: "Chile, Santiago", continent: "south-america" },
  ],
  // Regular Performance (vc2) first; High Performance (vhp, Intel) only where it seats a demand for less.
  types: [
    { name: "vc2-2c-4gb", vcpu: 2, ramGb: 4, cpu: "shared", includedDiskGb: 80, priceMonthlyUsd: 20 },
    { name: "vc2-4c-8gb", vcpu: 4, ramGb: 8, cpu: "shared", includedDiskGb: 160, priceMonthlyUsd: 40 },
    { name: "vc2-6c-16gb", vcpu: 6, ramGb: 16, cpu: "shared", includedDiskGb: 320, priceMonthlyUsd: 80 },
    { name: "vhp-8c-16gb-intel", vcpu: 8, ramGb: 16, cpu: "shared", includedDiskGb: 350, priceMonthlyUsd: 96 },
    { name: "vhp-12c-24gb-intel", vcpu: 12, ramGb: 24, cpu: "shared", includedDiskGb: 500, priceMonthlyUsd: 144 },
    { name: "vc2-8c-32gb", vcpu: 8, ramGb: 32, cpu: "shared", includedDiskGb: 640, priceMonthlyUsd: 160 },
    { name: "vc2-16c-64gb", vcpu: 16, ramGb: 64, cpu: "shared", includedDiskGb: 1280, priceMonthlyUsd: 320 },
  ],
  pricing: {
    asOf: "2026-10-02",
    diskPerGbMonthUsd: null,
    // The server's own IPv4 stays with it until it is destroyed. A reserved IP ($3 a month) would only
    // outlive a replaced server, and ignore_changes below means this one is never replaced.
    staticIpMonthlyUsd: 0,
    // Hourly up to 672 hours, so the monthly figure is the cap.
    note: "billed hourly, never more than the monthly price shown",
  },
  minDiskGb: 0,
  account: {
    fields: [
      {
        env: "VULTR_API_KEY",
        label: "API key",
        getUrl: "https://my.vultr.com/settings/#settingsapi",
        getHint: "Enable API, or Add Key on a newer console",
        secret: true,
        // Classic keys are 36 capitals and digits; the range leaves room for the newer access tokens.
        shape: /^[A-Za-z0-9]{30,64}$/,
        shapeHint: "a Vultr API key is one run of letters and digits, usually 36 long",
      },
    ],
    // The provider reads VULTR_API_KEY and nothing else (not vultr-cli's config file): no sign-in it finds by itself.
    ambient: [],
    // vultr-cli (3.11.0, cmd/root.go): one key, no contexts. VULTR_API_KEY wins over the file; the file is
    // vultr-cli.yaml in Go's user config dir if that exists, else ~/.vultr-cli.yaml (--config aside, no variable
    // moves it), and its one setting is `api-key` (viper folds the case). The plugin never reads that file, so
    // its key is handed over as VULTR_API_KEY.
    async detect(probe) {
      const found: FoundAccount[] = [];
      const shell = (probe.env.VULTR_API_KEY ?? "") !== "";
      if (shell) found.push({ name: "VULTR_API_KEY", label: "VULTR_API_KEY in this shell", active: true, ambient: true, values: {} });
      const inConfigDir = probe.configDir === null ? null : `${probe.configDir}/vultr-cli.yaml`;
      // Go's os.UserHomeDir is %USERPROFILE% on Windows, whatever HOME a Unix-like shell set.
      const home = probe.platform === "win32" ? probe.env.USERPROFILE || null : probe.home;
      const inHome = home === null ? null : `${home}/.vultr-cli.yaml`;
      // Mere presence decides, as Go's os.Stat does: an empty or unreadable one still hides the one in home.
      const path = inConfigDir !== null && (await probe.exists(inConfigDir)) ? inConfigDir : inHome;
      const text = path === null ? null : await probe.read(path);
      if (path === null || text === null) return found;
      let config: unknown;
      try {
        // "error", not the default "warn": a warning is printed with the line it is about, which can be the key's.
        config = parse(text, { logLevel: "error" });
      } catch {
        return found;
      }
      if (config === null || typeof config !== "object" || Array.isArray(config)) return found;
      const key = Object.entries(config).find(([k]) => k.toLowerCase() === "api-key")?.[1];
      if (typeof key !== "string" || key === "") return found;
      found.push({ name: "vultr-cli", label: "vultr-cli's API key", where: probe.show(path), active: !shell, ambient: false, values: { VULTR_API_KEY: key } });
      return found;
    },
    steps: [
      "Sign up at https://www.vultr.com/register/, press Create free account, then press Verify Your E-mail in the message Vultr sends.",
      "On the Billing page you land on, link a card (choose I just want to link my credit card - $0.00 deposit), or pay a small deposit another way such as PayPal; Vultr deploys no server before one or the other.",
      "Open https://my.vultr.com/settings/#settingsapi (Account, then API under OTHER) and press Enable API under Personal Access Token. On a newer console it is Vultr API under Orchestration: name a key foxden, pick an expiry that outlasts the server, press Add Key.",
      "Under Access Control on the same page, make sure Any IPv4 is listed and switched on, or enter this computer's public address and press Add; a key used from an address not on that list is refused.",
      "Copy the API key (letters and digits, usually 36 of them; a new one is shown once) and paste it here.",
    ],
    permissions:
      "a Vultr key cannot be limited to products: it can do everything its user can; give foxden a key of its own, with an expiry that outlasts the server (foxden needs the same key to delete it), and narrow Access Control to this computer's address if that address is fixed",
  },
  prerequisites: [
    "a verified email and, under Billing, a card linked or a small deposit paid; Vultr deploys nothing before one or the other",
    "the API enabled (Account, API), with Access Control allowing the computer that runs foxden",
    "room under Account, Limits: a new account's caps on servers and monthly cost can refuse the bigger types (Request Limit Increase raises them)",
  ],
  document: () => ({
    terraform: pinned("vultr", vultr.terraform),
    // Reads VULTR_API_KEY from its environment by itself.
    provider: { vultr: {} },
    data: {
      // GET /v2/account: the cheapest read that needs a valid key, so a wrong key, or one Access Control
      // refuses from this machine: fails at `plan`, before anything is created.
      vultr_account: { this: {} },
    },
    resource: {
      vultr_ssh_key: { this: { name: "${var.name}", ssh_key: "${trimspace(var.ssh_public_key)}" } },
      // Inbound rules only: a Vultr firewall group never filters what leaves the server, so all of that is open
      // (save the ports Vultr blocks on every account, SMTP's 25 among them; see the header).
      vultr_firewall_group: { this: { description: "${var.name}" } },
      vultr_firewall_rule: INBOUND,
      vultr_instance: {
        this: {
          label: "${var.name}",
          hostname: "${var.name}",
          region: "${var.region}",
          plan: "${var.instance_type}",
          os_id: UBUNTU_2404,
          ssh_key_ids: ["${vultr_ssh_key.this.id}"],
          firewall_group_id: "${vultr_firewall_group.this.id}",
          // Plain text: the provider base64-encodes it itself, so encoding it here would garble it.
          user_data: "${var.user_data}",
          // All four are replace-on-change (a new hostname reinstalls the OS, and Vultr reports the hostname
          // and image back): a later edit must never rebuild the box and lose its data.
          lifecycle: { ignore_changes: ["user_data", "ssh_key_ids", "os_id", "hostname"] },
        },
      },
    },
    output: {
      ipv4: { value: "${vultr_instance.this.main_ip}" },
      server_id: { value: "${vultr_instance.this.id}" },
    },
  }),
  explain(output) {
    if (/Invalid API token|Unauthorized IP/i.test(output)) {
      return "Vultr refused the API key; check it was copied whole and has not expired, and that Account, API, Access Control allows this computer (Any IPv4, or this machine's public address).";
    }
    if (/monthly fee limit|maximum number of (active )?(instances|servers)|instance limit/i.test(output)) {
      return "Vultr's limit for this account is reached (new accounts are capped on servers and monthly cost); press Request Limit Increase under Account, Limits, or delete an unused server.";
    }
    if (/Invalid plan chosen|plan.{0,40}(not available|unavailable|sold out|out of stock)/i.test(output)) {
      return "Vultr has no room for that server type in that region right now; try another region or another size.";
    }
    return null;
  },
};
