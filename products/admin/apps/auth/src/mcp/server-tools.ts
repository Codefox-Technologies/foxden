import type { AppId } from "@codefox/shared/contracts/events.ts";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { sidecarCheck } from "@codefox/shared/updates/registry-check.ts";
import { answerApply, readUpdatesStatus, releaseNotesUrl } from "@codefox/shared/updates/status.ts";
import { requestUpdate, updaterConfigured, updaterStatus } from "@codefox/shared/updates/updater-client.ts";
import { appDisplayName } from "@/components/app-mark";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { servesCliReleases } from "@/modules/cli-artifacts/service";
import { consoleLinks } from "@/lib/console-apps";
import { ADMIN_UPDATER } from "@/lib/updater";
import { workspaceProducts } from "@/lib/workspace-products";
import { accessHeardByApp } from "@/modules/feed/sync";
import { isMirroredApp, readAppMirror, type MirroredApp } from "@/modules/mirror/service";
import { CONTROL_OPS, controlState, tryControlRead } from "@/modules/server-control/client";
import { followServerJob } from "@/modules/server-control/job";
import { backupsView, configGroups, configView, copyState, healthView, redirectsView, sharedDomain, updatesView } from "@/modules/server-control/readers";
import { WEB_SUITE_FACTS } from "@/modules/server-control/ops";
import { checkDomainFor, listInstallable, startServerOp } from "@/modules/server-control/start";
import { readSetup } from "@/modules/setup/service";
import { askProductAndRecord } from "@/modules/updates/ask";
import { readProductUpdate } from "@/modules/updates/suite";
import { toolError, toolText, type McpToolset } from "./protocol";
import { APP_ID, BadArgument, NO_ARGS, destructiveWrite, optionalStr, ownerRead, read, str, write } from "./kit";

/**
 * The console's Server side as MCP tools (MCP parity): Products (update, restart, a product's own server
 * settings), Connections, Backups, System, and every operation the server's control service offers, through the same
 * functions the console's buttons call (`modules/server-control/start.ts`, `modules/updates/ask.ts`). The control
 * service checks everything again on the box and is the gate. No tool here takes or answers a credential: the
 * operations and fields that carry one are refused over MCP and named with the console page a person uses.
 */

const name = (id: string) => appDisplayName(id as AppId);

/** The products this server has beside Admin, as Products and System read them. */
async function products() {
  const links = consoleLinks(process.env).filter((link) => !link.current);
  const mirrors = await Promise.all(links.filter((link) => isMirroredApp(link.id)).map((link) => readAppMirror(link.id as MirroredApp)));
  return workspaceProducts(process.env, mirrors);
}

/**
 * No tool accepts a credential (packages/shared/src/mcp/AGENTS.md): an argument lives in the agent's transcript. The
 * operations whose point is a secret are refused whole, with the console page a person sets it on; an operation
 * that takes a secret beside other fields is refused only when the secret is in the call.
 */
const SECRET_OPS: Readonly<Record<string, string>> = {
  "captcha-set": "Captcha keys include a secret: an Owner saves them on the product's settings page under Products in the console.",
  "backup-offsite-set": "The off-site copy needs the bucket key's secret: an Owner sets it on Server, Backups in the console.",
};
const SECRET_FIELDS: Readonly<Record<string, string>> = {
  apiKey: "The email provider's key is a credential: an Owner pastes it on Server, Connections in the console. The sender's address (from) can be set here alone.",
  secret: "A secret is a credential: an Owner pastes it in the console.",
  secretAccessKey: "A bucket key's secret is a credential: an Owner sets it on Server, Backups in the console.",
  ...Object.fromEntries(
    Object.entries(WEB_SUITE_FACTS)
      .filter(([, fact]) => fact.secret)
      .map(([key, fact]) => [`fact:${key}`, `The ${fact.label} is a credential: an Owner sets it on Server, Connections in the console. The domains and tenants can be set here alone.`]),
  ),
};

/** Why this call cannot be made over MCP, or null. A product setting is a credential when the server says so. */
async function secretRefusal(op: string, fields: Record<string, unknown>): Promise<string | null> {
  if (SECRET_OPS[op]) return SECRET_OPS[op]!;
  for (const key of Object.keys(fields)) if (SECRET_FIELDS[key]) return SECRET_FIELDS[key]!;
  if (op === "config-set") {
    const product = typeof fields.product === "string" ? fields.product : "";
    const key = typeof fields.key === "string" ? fields.key : "";
    const keys = product ? configView(await tryControlRead("config", product as AppId)) : null;
    const setting = keys?.find((row) => row.key === key);
    if (!setting) return "Admin could not tell whether that setting is a credential, so it is not set over MCP: get_product_server_settings lists the product's settings.";
    if (setting.secret) return `${key} is a credential: an Owner sets it on the product's settings page under Products in the console.`;
  }
  return null;
}

/** The operations that take something away or replace what a product holds, so the call asks for the echo. */
const TAKES_AWAY = new Set(["domain-set", "config-unset", "captcha-clear", "backup-offsite-clear", "people-to-admin"]);

export const serverTools: McpToolset = [
  read(
    {
      name: "list_products",
      title: "List the products on this server",
      description:
        "Every product on this server (Products): whether it is connected to Admin, its version and whether a newer " +
        "one is published, whether it installs updates by itself, whether it has read the latest access changes, " +
        "and what is still to set up. update_product and restart_product act on one.",
      inputSchema: NO_ARGS,
    },
    async () => {
      const [setup, list, control] = await Promise.all([readSetup(), products(), controlState()]);
      const auto = control.state === "on" ? updatesView(await tryControlRead("updates")) : new Map();
      const heard = await accessHeardByApp(db, list.flatMap((p) => (p.mirror ? [p.mirror] : [])));
      const statuses = await Promise.all(list.map((p) => (isMirroredApp(p.id) ? readProductUpdate(p.id) : null)));
      return toolText({
        serverActions: control.state,
        products: list.map((p, i) => ({
          app: p.id,
          name: p.name,
          href: p.href,
          state: p.state,
          status: p.statusLabel,
          update: statuses[i] ?? null,
          server: auto.get(p.id) ?? null,
          accessHeard: heard.get(p.id) ?? null,
        })),
        admin: { server: auto.get("management") ?? null, build: readBuildStamp(process.env) },
        setup,
      });
    },
  ),

  ownerRead(
    {
      name: "get_product_server_settings",
      title: "Get a product's server settings",
      description:
        "One product's own server settings (Products, a product's settings): each setting's name, what it is for, " +
        "whether it is set and whether it may be changed from Admin, grouped as the page groups them. Never a " +
        "value: a switch shows its position only. run_server_operation with config-set or config-unset changes one.",
      inputSchema: {
        type: "object",
        properties: { app: { ...APP_ID, description: "The product's app id (management is Admin itself)." } },
        required: ["app"],
        additionalProperties: false,
      },
    },
    async (_caller, args) => {
      const id = str(args, "app");
      const control = await controlState();
      if (control.state !== "on") return toolError(`Server actions are ${control.state} on this server, so its settings cannot be read from Admin.`);
      if (!control.info.reads.includes("config")) return toolError("The server does not offer product settings yet. Update foxden on the server.");
      if (!control.info.products.includes(id)) return toolError("That is not a product on this server.");
      const keys = configView(await tryControlRead("config", id as AppId));
      if (!keys) return toolError("The server did not answer with this product's settings. Try again in a moment.");
      return toolText({ app: id, groups: configGroups(keys) });
    },
  ),

  write(
    {
      name: "update_product",
      title: "Update a product",
      description:
        "Ask one connected product to install the newest build its own update check offers (Products, Update). It " +
        "restarts and is back in a minute or two; list_products shows the new version after that.",
      inputSchema: {
        type: "object",
        properties: { app: { ...APP_ID, description: "The product's app id." } },
        required: ["app"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const app = str(args, "app");
      const asked = await askProductAndRecord(db, { app, kind: "update", actorIdentityId: caller.identityId });
      return asked.ok ? toolText(`${name(app)} is updating. It restarts in a minute or two.`) : toolError(asked.error);
    },
  ),

  write(
    {
      name: "restart_product",
      title: "Restart a product",
      description:
        "Restart one connected product on the build it is running, every container recreated, through its own " +
        "updater (Products, Restart). It is back in a minute or two.",
      inputSchema: {
        type: "object",
        properties: { app: { ...APP_ID, description: "The product's app id." } },
        required: ["app"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const app = str(args, "app");
      const asked = await askProductAndRecord(db, { app, kind: "restart", actorIdentityId: caller.identityId });
      return asked.ok ? toolText(`${name(app)} is restarting. It is back in a minute or two.`) : toolError(asked.error);
    },
  ),

  destructiveWrite(
    {
      name: "run_server_operation",
      title: "Ask the server to do something",
      description:
        "Ask the server to do one thing, as the console's server buttons do: back up (backup-run), update or " +
        "restart a product or all (update, restart), turn automatic updates on or off (update-auto), add a product " +
        "(product-add), set or clear a product's setting that is not a credential (config-set, config-unset), the " +
        "email sender's address (email-set with from), sign-in domains and Microsoft tenants (suite-set), clear " +
        "captcha keys (captcha-clear) or the off-site copy of backups (backup-offsite-clear), link the products " +
        "(link-set), hand a product's people to Admin (people-to-admin) or move every product to a domain " +
        "(domain-set). No credential is taken: a provider key, client secret, captcha secret, bucket secret or " +
        "secret setting is refused with the console page a person sets it on (captcha-set and backup-offsite-set " +
        "always are). fields are the form's fields; the answer is a job id to follow with get_server_job.",
      inputSchema: {
        type: "object",
        properties: {
          op: { type: "string", enum: [...CONTROL_OPS], description: "The operation." },
          fields: {
            type: "object",
            additionalProperties: { type: ["string", "boolean"] },
            description:
              "The operation's fields: product (an app id, or all for update and backup-run), on (update-auto), key " +
              "and value (config-set, for a setting that is not a credential), from (email-set), " +
              "fact:ALLOWED_EMAIL_DOMAINS or fact:ENTRA_ALLOWED_TENANTS plus force (suite-set), domain (domain-set).",
          },
        },
        required: ["op"],
        additionalProperties: false,
      },
    },
    {
      arg: "op",
      expect: (args) => (typeof args.op === "string" && TAKES_AWAY.has(args.op) ? args.op : null),
      describe: "Repeat the op to confirm one that takes something away or moves the suite (domain-set, config-unset, captcha-clear, backup-offsite-clear, people-to-admin).",
    },
    async (caller, args) => {
      const op = str(args, "op");
      const fields = args.fields ?? {};
      if (typeof fields !== "object" || fields === null || Array.isArray(fields)) throw new BadArgument("fields must be an object of the form's fields.");
      const refused = await secretRefusal(op, fields as Record<string, unknown>);
      if (refused) return toolError(`not_over_mcp: ${refused} No tool accepts a credential.`);
      const form = new FormData();
      form.set("op", op);
      for (const [key, value] of Object.entries(fields as Record<string, unknown>)) {
        if (typeof value !== "string" && typeof value !== "boolean") throw new BadArgument(`fields.${key} must be text or true/false.`);
        form.set(key, String(value));
      }
      const started = await startServerOp(db, form, caller.identityId, name);
      return started.ok ? toolText({ job: started.job, doing: started.doing }) : toolError(started.error);
    },
    { openWorld: true },
  ),

  ownerRead(
    {
      name: "get_server_job",
      title: "Follow a server job",
      description:
        "How a job run_server_operation started is doing: running, done, failed with the server's reason, waiting " +
        "(the server is restarting Admin itself; ask again) or lost. After a domain move, origin is Admin's new address.",
      inputSchema: {
        type: "object",
        properties: { job: { type: "string", description: "The job id run_server_operation answered with." } },
        required: ["job"],
        additionalProperties: false,
      },
    },
    async (_caller, args) => {
      const id = str(args, "job");
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) return toolError("not_found: no such job.");
      return toolText(await followServerJob(db, id, name));
    },
  ),

  ownerRead(
    {
      name: "list_installable_products",
      title: "List products that could be added",
      description:
        "The products this server could add, and whether each would fit on it and why not: what the Add a product " +
        "dialog lists. run_server_operation with product-add installs one.",
      inputSchema: NO_ARGS,
    },
    async () => {
      const listed = await listInstallable();
      return listed.ok ? toolText(listed.products) : toolError(listed.error);
    },
  ),

  ownerRead(
    {
      name: "check_domain",
      title: "Check a domain before moving to it",
      description:
        "Before moving every product to a domain: whether its wildcard record is in place and each product's new " +
        "name points at this server. Lookups only; nothing changes.",
      inputSchema: {
        type: "object",
        properties: { domain: { type: "string", description: "The domain, such as company.com." } },
        required: ["domain"],
        additionalProperties: false,
      },
    },
    async (_caller, args) => {
      const checked = await checkDomainFor(str(args, "domain"));
      return checked.ok ? toolText(checked.check) : toolError(checked.error);
    },
  ),

  read(
    {
      name: "get_backups",
      title: "Get the server's backups",
      description:
        "Each product's last backup (Backups): when, how big, whether it runs nightly, and whether a copy left the " +
        "server. run_server_operation with backup-run backs up now. Putting a backup back stays on the server.",
      inputSchema: NO_ARGS,
    },
    async () => {
      const control = await controlState();
      if (control.state !== "on") return toolText({ serverActions: control.state, backups: null });
      const view = backupsView(await tryControlRead("backups"));
      return toolText({
        serverActions: control.state,
        backups: view ? { ...view, rows: view.rows.map((row) => ({ ...row, copy: copyState(row) })) } : null,
      });
    },
  ),

  read(
    {
      name: "get_server_connections",
      title: "Get the server's shared connections",
      description:
        "What every product shares on this server (Connections): the email sender and Google and Microsoft sign-in, " +
        "whether each is set, and the redirect addresses a provider must be told. Never a secret.",
      inputSchema: NO_ARGS,
    },
    async () => {
      const [setup, control] = await Promise.all([readSetup(), controlState()]);
      const redirects =
        control.state === "on" && control.info.reads.includes("redirects") ? redirectsView(await tryControlRead("redirects")) : { google: [], microsoft: [] };
      return toolText({ serverActions: control.state, setup, redirects });
    },
  ),

  read(
    {
      name: "get_system_health",
      title: "Get the server's address and health",
      description:
        "The server itself (System): the address each product is reached at, the domain they share, whether the CLI " +
        "is served from here, and for an Owner the server's health check (what fails, what to look at, what passed).",
      inputSchema: NO_ARGS,
    },
    async (caller) => {
      const [list, control] = await Promise.all([products(), controlState()]);
      const own = env().APP_ORIGIN;
      const apex = process.env.CODEFOX_APEX?.trim() || sharedDomain([own, ...list.flatMap((p) => (p.href ? [p.href] : []))]);
      const health = caller.role === "owner" && control.state === "on" ? healthView(await tryControlRead("doctor")) : null;
      return toolText({
        admin: own,
        domain: apex,
        products: list.map((p) => ({ app: p.id, name: p.name, href: p.href || null })),
        servesCli: servesCliReleases(),
        serverActions: control.state,
        health,
      });
    },
  ),

  ownerRead(
    {
      name: "get_admin_updates",
      title: "Get Admin's own update status",
      description:
        "Admin's own version and whether a newer build is published, with its release notes, as Admin's update " +
        "panel shows when Admin is paired with its updater. update_admin installs it.",
      inputSchema: NO_ARGS,
    },
    async () =>
      toolText(
        await readUpdatesStatus({
          stamp: readBuildStamp(process.env),
          check: () => sidecarCheck(ADMIN_UPDATER),
          configured: updaterConfigured(ADMIN_UPDATER),
          journal: () => updaterStatus(ADMIN_UPDATER),
          notesUrl: releaseNotesUrl(process.env),
        }),
      ),
  ),

  write(
    {
      name: "update_admin",
      title: "Update Admin itself",
      description:
        "Ask Admin's own updater to install a newer build of Admin (the newest, or the tag you name), as Admin's " +
        "update panel does. Admin restarts and is back in a minute or two.",
      inputSchema: {
        type: "object",
        properties: { tag: { type: "string", description: "A build tag from get_admin_updates; omit for the newest." } },
        additionalProperties: false,
      },
    },
    async (_caller, args) => {
      const tag = optionalStr(args, "tag");
      const a = await answerApply({
        body: tag ? { tag } : {},
        configured: updaterConfigured(ADMIN_UPDATER),
        check: () => sidecarCheck(ADMIN_UPDATER),
        request: (t) => requestUpdate(ADMIN_UPDATER, t),
      });
      return a.status >= 400 ? toolError(JSON.stringify(a.body)) : toolText(a.body);
    },
  ),
];
