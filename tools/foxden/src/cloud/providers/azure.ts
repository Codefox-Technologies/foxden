/**
 * Microsoft Azure: a Linux virtual machine on its own network, in a resource
 * group named after the server, so giving it back is one group's worth of
 * deletes. The sign-in is a subscription plus either the az CLI's own login or
 * a service principal (an app identity with a secret), and the boot disk and
 * the static IPv4 are billed apart from the server.
 *
 * The Basv2 line is the cheapest at every size, sold under the same names in
 * every region listed, on one vCPU quota. It is burstable: each
 * vCPU runs at 30% (the "als" sizes) or 40% (the "as" sizes) sustained, and at
 * full speed while banked credits last (one credit is a vCPU-minute; an idle
 * B8als_v2 banks 144 an hour, up to 3,456). That carries the suite's web apps
 * and a few hours of meeting bots a day, not a box kept busy round the clock.
 * So the Dasv5 line sits beside it, the same AMD EPYC with no credits: what a
 * product whose manifest says `sustainedCpu` (Arctic's bot fleet) is put on.
 *
 * Read from hashicorp/azurerm v5.8.0's docs and source, the Azure Retail Prices
 * API and Canonical's image list, on 2026-10-02. What a fresh account trips on:
 * a free trial's small vCPU limit, a size a new subscription may not rent in a
 * busy region, a role on the subscription that takes minutes to arrive, and a
 * client secret pasted as its Secret ID instead of its value.
 *
 * The host key foxden injects holds: Ubuntu's Azure agent (walinuxagent) leaves
 * provisioning to cloud-init and is set never to regenerate host keys, and
 * cloud-init keeps the instance id stable across reboots, so the key is written
 * once. The agent does wait, up to 30 minutes each boot, for an RSA host key
 * foxden's cloud-init never writes: that delays VM extensions, not the server.
 * Azure's admin user is a formality: foxden's cloud-init lists only `deploy`
 * (no `default`), and by Microsoft's own note the admin user is then not made.
 */
import { parseIni } from "../detect.ts";
import { type CloudProvider, type FoundAccount, pinned } from "./types.ts";

/** The admin user Azure insists on. Not `deploy` (cloud-init makes that one), and not on Azure's reserved list. */
const ADMIN = "foxdenadmin";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The user az records for `az login --identity`: its tokens come from the machine's endpoint, never a cache. */
const MANAGED_IDENTITY = new Set(["systemAssignedIdentity", "userAssignedIdentity"]);

export const azure: CloudProvider = {
  id: "azure",
  name: "Microsoft Azure",
  blurb: "Microsoft's cloud, the pick if your company already uses Azure",
  needs: "a subscription ID and a service principal (or the az CLI's sign-in)",
  signUpUrl: "https://azure.microsoft.com/free/",
  terraform: { source: "hashicorp/azurerm", version: "5.8.0" },
  // Prices are US East's; each factor is that region's Basv2 list against it.
  regions: [
    { id: "eastus", label: "US East, Virginia", continent: "north-america" },
    { id: "westus2", label: "US West, Washington State", continent: "north-america" },
    { id: "canadacentral", label: "Canada, Toronto", continent: "north-america", priceFactor: 1.11 },
    { id: "brazilsouth", label: "Brazil, Sao Paulo", continent: "south-america", priceFactor: 1.61 },
    { id: "uksouth", label: "UK, London", continent: "europe", priceFactor: 1.13 },
    { id: "northeurope", label: "Ireland, Dublin", continent: "europe", priceFactor: 1.09 },
    { id: "westeurope", label: "Netherlands, Amsterdam", continent: "europe", priceFactor: 1.15 },
    { id: "germanywestcentral", label: "Germany, Frankfurt", continent: "europe", priceFactor: 1.15 },
    { id: "francecentral", label: "France, Paris", continent: "europe", priceFactor: 1.13 },
    { id: "swedencentral", label: "Sweden, Gavle", continent: "europe", priceFactor: 1.04 },
    { id: "centralindia", label: "India, Pune", continent: "asia", priceFactor: 0.66 },
    { id: "southeastasia", label: "Singapore", continent: "asia", priceFactor: 1.26 },
    { id: "japaneast", label: "Japan, Tokyo", continent: "asia", priceFactor: 1.3 },
    { id: "australiaeast", label: "Australia, Sydney", continent: "oceania", priceFactor: 1.26 },
  ],
  // Basv2: AMD EPYC, x86, burstable (see above); Dasv5: the same with no credits ($0.172 an hour for the D4,
  // read on 2026-10-06). Linux pay-as-you-go, 730 h, US East.
  types: [
    { name: "Standard_B2als_v2", vcpu: 2, ramGb: 4, cpu: "burstable", includedDiskGb: null, priceMonthlyUsd: 27.45 },
    { name: "Standard_B2as_v2", vcpu: 2, ramGb: 8, cpu: "burstable", includedDiskGb: null, priceMonthlyUsd: 54.9 },
    { name: "Standard_D2as_v5", vcpu: 2, ramGb: 8, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 62.78 },
    { name: "Standard_B4als_v2", vcpu: 4, ramGb: 8, cpu: "burstable", includedDiskGb: null, priceMonthlyUsd: 97.09 },
    { name: "Standard_B4as_v2", vcpu: 4, ramGb: 16, cpu: "burstable", includedDiskGb: null, priceMonthlyUsd: 109.5 },
    { name: "Standard_D4as_v5", vcpu: 4, ramGb: 16, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 125.56 },
    { name: "Standard_B8als_v2", vcpu: 8, ramGb: 16, cpu: "burstable", includedDiskGb: null, priceMonthlyUsd: 194.18 },
    { name: "Standard_B8as_v2", vcpu: 8, ramGb: 32, cpu: "burstable", includedDiskGb: null, priceMonthlyUsd: 219.73 },
    { name: "Standard_D8as_v5", vcpu: 8, ramGb: 32, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 251.12 },
    { name: "Standard_B16als_v2", vcpu: 16, ramGb: 32, cpu: "burstable", includedDiskGb: null, priceMonthlyUsd: 389.09 },
    { name: "Standard_B16as_v2", vcpu: 16, ramGb: 64, cpu: "burstable", includedDiskGb: null, priceMonthlyUsd: 439.46 },
    { name: "Standard_D16as_v5", vcpu: 16, ramGb: 64, cpu: "dedicated", includedDiskGb: null, priceMonthlyUsd: 502.24 },
  ],
  pricing: {
    asOf: "2026-10-02",
    // Standard SSD: $2.40 for 32 GB, $4.80 for 64, $9.60 for 128, the next tier up is what is billed.
    diskPerGbMonthUsd: 0.075,
    // A Standard static IPv4, $0.005 an hour, billed whether or not the server is running.
    staticIpMonthlyUsd: 3.65,
    note: "the disk is billed by size tier (60 GB pays for 64) plus about $0.002 per 10,000 disk operations; traffic out past 100 GB a month is about $0.087/GB",
  },
  // Canonical's Ubuntu 24.04 image is 30 GB; the OS disk can be no smaller.
  minDiskGb: 30,
  account: {
    // The plugin reads every one of these by itself; the subscription is always asked for, so a person
    // with more than one is never billed on whichever the az CLI happens to default to.
    fields: [
      {
        env: "ARM_SUBSCRIPTION_ID",
        label: "Subscription ID",
        getUrl: "https://shell.azure.com",
        getHint: "run: az account show --query id -o tsv",
        secret: false,
        shape: GUID,
        shapeHint: "a subscription ID is a GUID: 8-4-4-4-12 letters and digits, as az account show prints it",
      },
      {
        env: "ARM_CLIENT_ID",
        label: "app ID (appId)",
        getUrl: "https://shell.azure.com",
        getHint: "the appId line of az ad sp create-for-rbac",
        secret: false,
        ambientCovers: true,
        shape: GUID,
        shapeHint: "the app ID is the GUID az printed as appId",
      },
      {
        env: "ARM_TENANT_ID",
        label: "tenant ID (tenant)",
        getUrl: "https://shell.azure.com",
        getHint: "the tenant line of az ad sp create-for-rbac",
        secret: false,
        ambientCovers: true,
        shape: GUID,
        shapeHint: "the tenant ID is the GUID az printed as tenant",
      },
      {
        env: "ARM_CLIENT_SECRET",
        label: "client secret (password)",
        getUrl: "https://shell.azure.com",
        getHint: "the password line of az ad sp create-for-rbac, shown once",
        secret: true,
        ambientCovers: true,
        // Azure makes the value (about 40 characters); a GUID here is the secret's ID, the usual wrong paste.
        shape: /^(?![0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$)[\x21-\x7e]{30,128}$/i,
        shapeHint: "the client secret is the password az printed (about 40 characters), not a GUID",
      },
    ],
    // The plugin signs in through `az` by itself when no service principal is given. Not azureProfile.json:
    // any az command writes that, signed in or not. The token cache appears at the first az login
    // (.bin where az encrypts it, Windows by default).
    ambient: [{ label: "the az CLI's sign-in (~/.azure)", files: [".azure/msal_token_cache.json", ".azure/msal_token_cache.bin"] }],
    // az (azure-cli 2.90, core/_environment.py, _profile.py, auth/identity.py): its files are in AZURE_CONFIG_DIR,
    // else ~/.azure (%USERPROFILE%\.azure on Windows). azureProfile.json lists every subscription az signed in to,
    // its default `isDefault`; az logout and az account clear take them out. Only an Enabled one in the public
    // cloud is one `az account list` shows, which the plugin checks it against. A person's or service principal's
    // tokens are in the MSAL cache az login writes; a managed identity's and Cloud Shell's are fetched each time.
    // The plugin runs az itself for a token `--subscription <id>` (go-azure-sdk, sdk/auth/azure_cli_authorizer.go),
    // which az answers from that subscription's own account and tenant: the subscription is all foxden hands over.
    // Before any token it runs `az account show` (sdk/internal/azurecli/azcli.go), which az refuses unless exactly
    // one subscription in its cloud is the default: after `az logout` of the default's user there is none.
    async detect(probe) {
      const home = probe.platform === "win32" ? probe.env.USERPROFILE : probe.home;
      // Set but empty is az's too (knack reads it with os.environ.get), and az then fails to start.
      const raw = probe.env.AZURE_CONFIG_DIR ?? (home ? `${home}/.azure` : "");
      const dir = probe.platform === "win32" ? raw.replace(/\\/g, "/") : raw;
      // A relative directory is az's from where it runs, and the plugin runs it in Terraform's directory, not this one.
      if (!(probe.platform === "win32" ? /^([a-z]:\/|\/\/)/i : /^\//).test(dir)) return [];
      const path = `${dir}/azureProfile.json`;
      const text = await probe.read(path);
      if (text === null) return [];
      let profile: unknown;
      try {
        profile = JSON.parse(text);
      } catch {
        return [];
      }
      const subscriptions = profile !== null && typeof profile === "object" ? (profile as Record<string, unknown>).subscriptions : undefined;
      if (!Array.isArray(subscriptions)) return [];
      // az's own config: a variable AZURE_<SECTION>_<OPTION> wins over the file (knack's CLIConfig.get).
      const config = parseIni((await probe.read(`${dir}/config`)) ?? "");
      if ((probe.env.AZURE_CLOUD_NAME ?? config.get("cloud")?.name ?? "AzureCloud") !== "AzureCloud") return [];
      // A location may be written as its display name ("West Europe"); the id is that, lower case, unspaced.
      const region = (probe.env.AZURE_DEFAULTS_LOCATION ?? config.get("defaults")?.location ?? "").toLowerCase().replace(/\s/g, "");
      const entries = subscriptions.filter((s): s is Record<string, unknown> => s !== null && typeof s === "object");
      if (entries.filter((s) => s.environmentName === "AzureCloud" && s.isDefault === true).length !== 1) return [];
      const cached = (await probe.exists(`${dir}/msal_token_cache.json`)) || (await probe.exists(`${dir}/msal_token_cache.bin`));
      const usable: Array<{ id: string; name: string; isDefault: boolean }> = [];
      for (const s of entries) {
        const { id, name, state, isDefault, environmentName, user } = s;
        // `az login --allow-no-subscriptions` records each tenant as an account of this name, its id the tenant's.
        if (typeof id !== "string" || state !== "Enabled" || environmentName !== "AzureCloud" || name === "N/A(tenant level account)") continue;
        const who = (user !== null && typeof user === "object" ? user : {}) as Record<string, unknown>;
        // az reads user.name for every token it gets (_profile.py, _parse_managed_identity_account).
        if (typeof who.name !== "string") continue;
        const managed = MANAGED_IDENTITY.has(who.name);
        const cloudShell = who.cloudShellID === true && (probe.env.ACC_CLOUD ?? "") !== "";
        if (!cached && !managed && !cloudShell) continue;
        usable.push({ id, name: typeof name === "string" ? name : "", isDefault: isDefault === true });
      }
      // ARM_SUBSCRIPTION_ID in the shell is the plugin's own choice and outranks a found one (credentials.ts), so it is
      // the only one offered: picking another would rent in the shell's while the server's record named the pick.
      const shell = (probe.env.ARM_SUBSCRIPTION_ID ?? "").toLowerCase();
      const pick = shell !== "" ? shell : usable.find((s) => s.isDefault)?.id.toLowerCase();
      const found: FoundAccount[] = [];
      const seen = new Set<string>();
      for (const s of usable) {
        // The id, not the name: names repeat ("Azure subscription 1" is every new account's) and change; az takes either.
        const key = s.id.toLowerCase();
        if (seen.has(key) || (shell !== "" && key !== shell)) continue;
        seen.add(key);
        found.push({
          name: key,
          label: s.name === "" ? `az subscription ${key}` : `az subscription "${s.name}", id ${key}`,
          where: probe.show(path),
          active: key === pick,
          ambient: true,
          values: { ARM_SUBSCRIPTION_ID: s.id },
          ...(region !== "" ? { region } : {}),
        });
      }
      return found;
    },
    steps: [
      "Open https://azure.microsoft.com/free/ and press Pay as you go (or Try Azure for free), then sign up with a Microsoft account, a phone number and a card.",
      "Open https://shell.azure.com and sign in with that account, then choose Bash; if it asks about storage, pick No storage account required, then Apply. If it says the subscription is not registered to Microsoft.CloudShell, open Subscriptions in https://portal.azure.com, then Resource providers, select Microsoft.CloudShell, press Register, and open the shell again.",
      "Type az account show --query id -o tsv and press Enter. The line it prints is your Subscription ID.",
      "Type az ad sp create-for-rbac --name foxden --role Contributor --scopes /subscriptions/$(az account show --query id -o tsv) and press Enter; it prints appId, password and tenant, the password only this once.",
      "foxden asks for four values in turn: the Subscription ID, then appId, tenant and password from that output. Copy each one and paste it here.",
    ],
    permissions:
      "Contributor on the one subscription the server is billed to (Owner is not needed); a tighter custom role needs read on the subscription, write, delete and join on resource groups, virtual networks, public IP addresses, network security groups, network interfaces, virtual machines and disks, and register on Microsoft.Compute and Microsoft.Network until both are registered",
    // Tried before a pasted secret (a certificate), refused beside it (the file paths), or a different
    // endpoint to send it to (the environment overrides).
    conflicts: [
      "ARM_CLIENT_CERTIFICATE",
      "ARM_CLIENT_CERTIFICATE_PATH",
      "ARM_CLIENT_ID_FILE_PATH",
      "ARM_CLIENT_SECRET_FILE_PATH",
      "ARM_ENVIRONMENT",
      "ARM_METADATA_HOSTNAME",
    ],
  },
  prerequisites: [
    "a subscription with a payment method; a free trial stops after 30 days and allows 4 vCPUs per region, which cannot be raised, so upgrade it to pay-as-you-go under Subscriptions in https://portal.azure.com for anything past one app",
    "vCPU quota in the chosen region for the size: Total Regional vCPUs and Standard Basv2 Family vCPUs (Standard DASv5 Family vCPUs for Arctic), under Quotas, Compute in the portal (new subscriptions often start at 10 or fewer)",
    "an Owner of the subscription to run the steps (whoever made it is one), so the service principal can be given Contributor",
    "the Microsoft.Compute and Microsoft.Network resource providers registered; foxden's first plan registers both, which can take a few minutes",
  ],
  // Ubuntu's Azure agent waits up to 30 minutes, every boot, for an RSA host key (SshHostKeyPairType=rsa) that
  // foxden's cloud-init never writes: extensions such as Run Command stall meanwhile. Point it at the ed25519
  // key cloud-init did write, and restart it without waiting on the boot that is still running.
  bootCommands: [
    ["sed", "-i", "s/Provisioning.SshHostKeyPairType=rsa/Provisioning.SshHostKeyPairType=ed25519/", "/etc/waagent.conf"],
    ["systemctl", "restart", "--no-block", "walinuxagent.service"],
  ],
  document: () => ({
    terraform: pinned("azurerm", azure.terraform),
    provider: {
      azurerm: {
        // Required, even empty.
        features: {},
        // azurerm 5 registers nothing by default, and a fresh subscription has neither: the first VM call would fail.
        resource_providers_to_register: ["Microsoft.Compute", "Microsoft.Network"],
      },
    },
    data: {
      // GET on the subscription itself: a wrong secret, tenant or app ID, or a sign-in with no role on this
      // subscription, fails at `plan`: before anything is created.
      azurerm_subscription: { this: {} },
    },
    resource: {
      azurerm_resource_group: { this: { name: "${var.name}-rg", location: "${var.region}" } },
      azurerm_virtual_network: {
        this: {
          name: "${var.name}-vnet",
          resource_group_name: "${azurerm_resource_group.this.name}",
          location: "${azurerm_resource_group.this.location}",
          address_space: ["10.0.0.0/16"],
        },
      },
      azurerm_subnet: {
        this: {
          name: "${var.name}-subnet",
          resource_group_name: "${azurerm_resource_group.this.name}",
          virtual_network_name: "${azurerm_virtual_network.this.name}",
          address_prefixes: ["10.0.1.0/24"],
        },
      },
      // Standard and Static: the address is the server's for as long as it exists, through stops and resizes.
      azurerm_public_ip: {
        this: {
          name: "${var.name}-ip",
          resource_group_name: "${azurerm_resource_group.this.name}",
          location: "${azurerm_resource_group.this.location}",
          sku: "Standard",
          allocation_method: "Static",
          ip_version: "IPv4",
        },
      },
      // A Standard address is closed until a security group opens it. No outbound rule on purpose: Azure's
      // defaults let everything out, and its defaults let nothing in from the internet but what is listed here.
      azurerm_network_security_group: {
        this: {
          name: "${var.name}-nsg",
          resource_group_name: "${azurerm_resource_group.this.name}",
          location: "${azurerm_resource_group.this.location}",
        },
      },
      // A rule of its own, not inline: an inline rule in JSON must spell out every one of its attributes.
      azurerm_network_security_rule: {
        ssh_web: {
          name: "ssh-http-https",
          resource_group_name: "${azurerm_resource_group.this.name}",
          network_security_group_name: "${azurerm_network_security_group.this.name}",
          priority: 100,
          direction: "Inbound",
          access: "Allow",
          protocol: "Tcp",
          source_port_range: "*",
          destination_port_ranges: ["22", "80", "443"],
          // "*" is any address, IPv4 and IPv6.
          source_address_prefix: "*",
          destination_address_prefix: "*",
        },
      },
      azurerm_network_interface: {
        this: {
          name: "${var.name}-nic",
          resource_group_name: "${azurerm_resource_group.this.name}",
          location: "${azurerm_resource_group.this.location}",
          ip_configuration: [
            {
              name: "primary",
              subnet_id: "${azurerm_subnet.this.id}",
              private_ip_address_allocation: "Dynamic",
              public_ip_address_id: "${azurerm_public_ip.this.id}",
            },
          ],
        },
      },
      azurerm_network_interface_security_group_association: {
        this: {
          network_interface_id: "${azurerm_network_interface.this.id}",
          network_security_group_id: "${azurerm_network_security_group.this.id}",
        },
      },
      azurerm_linux_virtual_machine: {
        this: {
          name: "${var.name}",
          resource_group_name: "${azurerm_resource_group.this.name}",
          location: "${azurerm_resource_group.this.location}",
          size: "${var.instance_type}",
          network_interface_ids: ["${azurerm_network_interface.this.id}"],
          admin_username: ADMIN,
          disable_password_authentication: true,
          // Azure takes ed25519 and RSA of 2048 bits and up; foxden's own key is ed25519.
          admin_ssh_key: [{ username: ADMIN, public_key: "${trimspace(var.ssh_public_key)}" }],
          os_disk: { caching: "ReadWrite", storage_account_type: "StandardSSD_LRS", disk_size_gb: "${var.disk_gb}" },
          source_image_reference: { publisher: "Canonical", offer: "ubuntu-24_04-lts", sku: "server", version: "latest" },
          // custom_data, not user_data: it is what cloud-init reads at first boot, and it must be base64 (64 KB at most).
          custom_data: "${base64encode(var.user_data)}",
          // All three are replace-on-change: a later edit must never rebuild the box and lose its data.
          // Name, location and resource group are too, but move only with the name and region, which a resume refuses to change.
          lifecycle: { ignore_changes: ["custom_data", "admin_ssh_key", "source_image_reference"] },
        },
      },
    },
    output: {
      ipv4: { value: "${azurerm_public_ip.this.ip_address}" },
      server_id: { value: "${azurerm_linux_virtual_machine.this.id}" },
    },
  }),
  // Azure's error codes (and Entra's AADSTS numbers) appear verbatim in what the plugin prints.
  explain(output) {
    if (/AADSTS7000215/.test(output)) {
      return "Azure refused the client secret. Paste the password az printed (or, in the portal, the secret's Value), not its Secret ID.";
    }
    if (/AADSTS7000222/.test(output)) {
      return "the client secret has expired; make a new one at https://shell.azure.com with az ad sp credential reset --id <appId>, and paste the password it prints.";
    }
    if (/AADSTS90002|AADSTS700016/.test(output)) {
      return "Azure found no such app in that tenant. Check that the app ID and tenant ID are appId and tenant from the same az ad sp create-for-rbac output.";
    }
    if (/AADSTS50076|AADSTS50079|AADSTS700082|az login/.test(output)) {
      return "the az CLI's sign-in on this computer has expired or needs multi-factor authentication again; run az login, then try again.";
    }
    if (/AuthorizationFailed/.test(output)) {
      return "the sign-in has no role on this subscription yet: a role given minutes ago can take 5 to 10 minutes to arrive, so wait and try again; otherwise give it Contributor under Access control (IAM) on the subscription.";
    }
    if (/SubscriptionNotFound|Subscription \(Subscription: .*\) was not found/.test(output)) {
      return "Azure shows this sign-in no subscription with that ID. Check it with az account show --query id -o tsv, or wait a few minutes if the role was given just now.";
    }
    if (/ReadOnlyDisabledSubscription|subscription .* is disabled/i.test(output)) {
      return "this Azure subscription is disabled: a free trial past its 30 days or its credit, or an unpaid bill; upgrade or re-enable it at https://portal.azure.com under Subscriptions.";
    }
    // Two wordings: "exceeding approved <family> Cores quota" and, from a free trial, "exceeding quota limits of Core".
    if (/exceeding (approved .*)?quota/i.test(output)) {
      return "the subscription's vCPU quota in this region is smaller than this size; ask for more under Quotas, Compute in https://portal.azure.com (small increases are often approved in minutes; a free trial must first be upgraded), or pick a smaller size.";
    }
    if (/SkuNotAvailable|NotAvailableForSubscription|AllocationFailed/.test(output)) {
      return "Azure will not rent that size to this subscription in that region right now. Try another region (westeurope and eastus are often full for new subscriptions) or another size.";
    }
    if (/RequestDisallowedByPolicy/.test(output)) {
      return "an Azure Policy on this subscription refuses what foxden asked for (often the region or the size); ask whoever runs your company's Azure account, or try another region.";
    }
    if (/SSH key is not supported|SSH key has \d+ bits/.test(output)) {
      return "Azure takes only ed25519 SSH keys, or RSA of 2048 bits and up. Leave out --ssh-key and foxden makes an ed25519 key for this server.";
    }
    if (/already exists - to be managed via Terraform/.test(output)) {
      return "this subscription already has a resource group named after this server; choose another name, or delete that group under Resource groups in https://portal.azure.com if it is left from an earlier try.";
    }
    return null;
  },
};
