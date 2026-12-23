import { APP_IDS, type AppId } from "@codefox/shared/contracts/events.ts";
import { productName as fullProductName } from "@/lib/workspace-products";
import { levelLabel } from "@/lib/access-words";
import { PRODUCT_ACTIVITY_WORDS } from "@/lib/product-activity-words";
import { formatBytes, formatDateTime } from "@codefox/shared/format/index.ts";

/**
 * The activity log in plain words. A row is stored under a machine key (`grant.role_changed`) with the fields that
 * changed; a person reading the log wants "Level changed". The key stays the stored fact and is never shown as the
 * heading: this file is the one place its words live, and `activity-words.test.ts` fails when the console writes a
 * key that has no words here.
 */
const WORDS: Record<string, string> = {
  "app_identity.linked": "Linked to their account in a product",
  "cli_artifact.downloaded": "Installer downloaded",
  "cli_artifact.refused": "Installer download refused",
  "console.bootstrapped": "Admin set up",
  "console.setup_link_used": "Signed in with the setup link",
  "console.signed_in": "Signed in to Admin",
  "directory.connected": "Directory connected",
  "directory.disconnected": "Directory disconnected",
  "directory_rule.created": "Directory rule added",
  "directory_rule.deleted": "Directory rule removed",
  "event_subscription.app_removed": "Event delivery: product removed",
  "event_subscription.app_set": "Event delivery: product set",
  "event_subscription.created": "Event delivery added",
  "event_subscription.deleted": "Event delivery removed",
  "access.asked": "App asked for",
  "grant.created": "Access given",
  "grant.revoked": "Access removed",
  "grant.role_changed": "Level changed",
  "hosted_name.claimed": "Web address claimed",
  "hosted_name.refused": "Web address refused",
  "hosted_name.released": "Web address released",
  "hosted_name.renewed": "Web address renewed",
  "hosted_name.superseded": "Web address replaced",
  "hosted_name.verified": "Web address verified",
  "identity.access_mailed": "Person emailed about their access",
  "identity.agent_created": "Agent added",
  "identity.auto_granted_management": "Admin access given automatically",
  "identity.moved": "Person moved",
  "identity.name_reset": "Name follows their sign-in again",
  "identity.photo_changed": "Photo changed",
  "identity.photo_removed": "Photo removed",
  "identity.provisioned": "Person joined",
  "identity.reinstated": "Person reinstated",
  "identity.renamed": "Person renamed",
  "identity.sso_claimed": "Sign-in claimed",
  "identity.sso_linked": "Sign-in linked",
  "identity.suspended": "Person suspended",
  "identity.switched_off_in_products": "Person removed earlier switched off in their products",
  "identity.work_handed_over": "Person's work passed to a colleague",
  "install_code.created": "Install code created",
  "install_code.revoked": "Install code removed",
  "invitation.accepted": "Invitation accepted",
  "invitation.created": "Invitation created",
  "invitation.grant_skipped": "Invitation: a level was skipped",
  "invitation.mailed": "Invitation emailed",
  "invitation.revoked": "Invitation cancelled",
  "llm_app_limits.updated": "AI limits changed",
  "llm_deployment_limits.updated": "AI limits for people and the whole server changed",
  "llm_evaluated_model.marked": "AI model marked as evaluated",
  "llm_evaluated_model.unmarked": "AI model no longer marked as evaluated",
  "llm_provider_key.added": "AI key added",
  "llm_provider_key.removed": "AI key removed",
  "llm_routing_policy.cleared": "AI model choice reset",
  "llm_routing_policy.updated": "AI model choice changed",
  "mcp.tool_invoked": "Assistant used a tool",
  "mcp_failure_note.saved": "Note on a failed assistant call saved",
  "mcp_key.created": "Assistant connected",
  "mcp_key.revoked": "Assistant disconnected",
  "mcp_oauth_client.agent_created": "Agent's assistant app registered",
  "assistant_send.approved": "Assistant's message outside approved",
  "assistant_send.declined": "Assistant's message outside declined",
  "mcp_oauth_client.agent_deleted": "Agent's assistant app removed",
  "mcp_oauth_client.created": "Assistant app registered",
  "mcp_oauth_client.deleted": "Assistant app removed",
  "oauth_client.redirect_uris_changed": "Sign-in return address changed",
  "org.brand_updated": "Brand changed",
  "org.created": "Company created",
  "org.offboarded": "Company closed",
  "org.reinstated": "Company reopened",
  "org.sign_in_providers_changed": "Sign-in options changed",
  "org.suite_run_without_asking": "Assistants asking before acting: changed",
  "org.outside_waits": "Assistants waiting before they send outside: changed",
  "org.updated": "Company settings changed",
  "product.update_requested": "Product update started",
  "product.restart_requested": "Product restart started",
  // A server action is two entries (`modules/server-control/log.ts`): `..._requested` when an Owner asks, which
  // says only that it was asked for, then `..._finished` or `..._failed` once, when the job ends.
  "server.auto_update_failed": "Automatic updates could not be changed",
  "server.auto_update_finished": "Automatic updates changed",
  "server.auto_update_requested": "Asked to change automatic updates",
  "server.backup_failed": "Backup failed",
  "server.backup_finished": "Backup finished",
  "server.backup_offsite_clear_failed": "Off-site backup copy could not be stopped",
  "server.backup_offsite_clear_finished": "Off-site backup copy stopped",
  "server.backup_offsite_clear_requested": "Asked to stop the off-site backup copy",
  "server.backup_offsite_failed": "Off-site backup copy could not be set",
  "server.backup_offsite_finished": "Off-site backup copy set",
  "server.backup_offsite_requested": "Asked to set where backups are copied",
  "server.backup_requested": "Backup asked for",
  "server.domain_change_failed": "Move to a new domain failed",
  "server.domain_change_finished": "Moved to a new domain",
  "server.domain_change_requested": "Move to a new domain asked for",
  "server.email_change_failed": "Email sender could not be changed",
  "server.email_change_finished": "Email sender changed",
  "server.email_change_requested": "Email sender change asked for",
  "server.links_failed": "Products could not be connected to each other",
  "server.links_finished": "Products connected to each other",
  "server.links_requested": "Asked to connect the products to each other",
  "server.captcha_clear_failed": "Captcha keys could not be removed",
  "server.captcha_clear_finished": "Captcha keys removed",
  "server.captcha_clear_requested": "Asked to remove the captcha keys",
  "server.captcha_save_failed": "Captcha keys could not be saved",
  "server.captcha_save_finished": "Captcha keys saved",
  "server.captcha_save_requested": "Asked to save the captcha keys",
  "server.people_handover_failed": "A product's people could not be handed to Admin",
  "server.people_handover_finished": "A product's people handed to Admin",
  "server.people_handover_requested": "Asked to hand a product's people to Admin",
  "server.product_add_failed": "Product install failed",
  "server.product_add_finished": "Product installed",
  "server.product_add_requested": "Product install asked for",
  "server.restart_failed": "Product restart failed",
  "server.restart_finished": "Product restarted",
  "server.restart_requested": "Product restart asked for",
  "server.setting_change_failed": "Shared setting could not be changed",
  "server.setting_change_finished": "Shared setting changed",
  "server.setting_change_requested": "Shared setting change asked for",
  "server.setting_clear_failed": "Product setting could not be cleared",
  "server.setting_clear_finished": "Product setting cleared",
  "server.setting_clear_requested": "Asked to clear a product setting",
  "server.setting_save_failed": "Product setting could not be saved",
  "server.setting_save_finished": "Product setting saved",
  "server.setting_save_requested": "Asked to save a product setting",
  "server.update_failed": "Product update failed",
  "server.update_finished": "Product updated",
  "server.update_requested": "Product update asked for",
  // A person's standing grant for reads while nobody is there (`modules/suite-read/standing.ts`), and each read it let through.
  "standing_read.granted": "Allowed routines to read while away",
  "standing_read.revoked": "Stopped routines reading while away",
  "standing_read.used": "Read for a routine while away",
  // Written when the job started, earlier, under words that claimed it was done: read as asked for.
  "server.backup_offsite_cleared": "Asked to stop the off-site backup copy",
  "server.setting_cleared": "Asked to clear a product setting",
  "server.setting_saved": "Asked to save a product setting",
  "suite_file.created": "File saved",
  "suite_file.deleted": "File deleted",
  "suite_file.moved_to_store": "File moved to storage",
  "suite_file.purged": "File expired and removed",
  "suite_file.read": "File read",
  "suite_file.upload_started": "File upload started",
  "suite_schedule.created": "Scheduled action created",
  "suite_schedule.paused": "Scheduled action paused",
};

/** A stored name in words: `autoProvision` and `auto_provision` are both "Auto provision". */
export function plainName(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_.]+/g, " ").trim().toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : name;
}

/** The last word of a key that names an act ("form.create"), as what was done ("Form created"). */
const DONE: Readonly<Record<string, string>> = {
  add: "added", apply: "applied", archive: "archived", cancel: "cancelled", change: "changed", clear: "cleared",
  close: "closed", connect: "connected", create: "created", delete: "deleted", disable: "switched off",
  disconnect: "disconnected", download: "downloaded", edit: "edited", enable: "switched on", export: "exported",
  import: "imported", install: "installed", invite: "invited", mint: "made", move: "moved", open: "opened",
  publish: "published", read: "read", reject: "rejected", remove: "removed", rename: "renamed", reopen: "reopened",
  replay: "sent again", request: "asked for", reset: "reset", restore: "restored", retry: "tried again",
  revoke: "revoked", rotate: "replaced", save: "saved", send: "sent", set: "set", start: "started", stop: "stopped",
  submit: "submitted", switch: "switched", toggle: "switched", unpublish: "unpublished", update: "changed",
  upload: "uploaded", view: "viewed",
};

/** A key nobody gave words yet, read as a sentence: "form.create" is "Form created", "brain.load_started" "Brain load started". */
function unknownKey(action: string): string {
  const words = plainName(action).split(" ");
  const last = words.at(-1)!.toLowerCase();
  if (words.length > 1 && DONE[last]) words[words.length - 1] = DONE[last]!;
  return words.join(" ");
}

/**
 * What happened, in words. `app` is the product the entry came from: a product's key has its words in
 * `product-activity-words.ts`, Admin's own here. A key with no words still reads as a sentence, never as a key.
 */
export function activityLabel(action: string, app?: string): string {
  const own = !app || app === "management";
  return (own ? WORDS[action] : PRODUCT_ACTIVITY_WORDS[app as AppId]?.[action]) ?? unknownKey(action);
}

/** Taking something away reads in the danger tone, adding in the success tone, anything else plain. */
export function activityTone(action: string): "bad" | "good" | "neutral" {
  if (/\.(revoked|suspended|offboarded|deleted|removed|refused|purged)$/.test(action) || /^server\.[a-z_]+_failed$/.test(action)) return "bad";
  if (/\.(created|granted|linked|accepted|reinstated|bootstrapped|added|connected|verified|claimed)$/.test(action) || /^server\.[a-z_]+_finished$/.test(action)) return "good";
  return "neutral";
}

/** A stored id (`inv_01k…`, `idn_…`): nobody reads one, so it never stands as the content of a line. */
const ID_VALUE = /^[a-z]{2,4}_[a-z0-9]{10,}$/;
const looksLikeId = (value: unknown) => typeof value === "string" && ID_VALUE.test(value);
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/** The value as words, or null when it is something a line cannot name (a structure, an id): then it is left out. */
function plainValue(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return "nothing";
  if (value === true) return "yes";
  if (value === false) return "no";
  if (typeof value === "string") {
    if (looksLikeId(value)) return null;
    // An instant reads in the page's own date format (`When`), never as the stored ISO string.
    if (ISO_INSTANT.test(value) && !Number.isNaN(Date.parse(value))) return `${formatDateTime(new Date(value), { timeZone: "UTC" })} UTC`;
    return value;
  }
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "none";
    const said = value.map((item) => (item !== null && typeof item === "object" ? null : plainValue(item)));
    return said.every((item) => item !== null) ? said.join(", ") : null;
  }
  return null;
}

/** What a row needs from the page to word its fields: the names of the people its ids point at. */
interface ActivityContext {
  /** Identity id to the name (or email) to show. An id not here is somebody removed since. */
  names?: ReadonlyMap<string, string>;
  /** The product the row is about, when its fields do not say (a level is a product's own word). */
  app?: string;
}

/** Fields that hold the id of a person or agent, with what to call the field. */
const IDENTITY_FIELDS: Readonly<Record<string, string>> = {
  identityId: "Person",
  agentIdentityId: "Agent",
  ownerIdentityId: "Belongs to",
  owner: "Belongs to",
};

/** How somebody came in or how a thing was chosen, for the stored `via` values. */
const VIA_WORDS: Readonly<Record<string, string>> = {
  BOOTSTRAP_ADMIN_EMAIL: "the first owner, set at install",
  home_org_domain_auto_admin: "their email is on the company's domain",
  first_signin_of_unlinked_identity: "their first sign-in",
  invitation: "an invitation",
  upload_url: "an upload link",
  chosen: "chosen by hand",
  key_prefix: "recognised from the key",
};

const PROVIDER_WORDS: Readonly<Record<string, string>> = { google: "Google", microsoft: "Microsoft", entra: "Microsoft", email: "Email link" };

const APP_ID_SET: ReadonlySet<string> = new Set(APP_IDS);
// The name every Admin screen uses for a product ("Fennec CRM"), as the Activity page's Where column says it.
const productName = (id: string) => (APP_ID_SET.has(id) ? fullProductName(id as AppId) : id.charAt(0).toUpperCase() + id.slice(1));

/** A product with the level it gives, as an invitation records it: `{ app: "fennec", role: "member" }` is "Fennec: Can use". */
const isAppLevel = (item: unknown): item is { app: string; role?: unknown } =>
  item !== null && typeof item === "object" && typeof (item as { app?: unknown }).app === "string";
const hasLevels = (value: unknown) => (Array.isArray(value) ? value.some(isAppLevel) : isAppLevel(value));

function productWords(value: unknown): string | null {
  const one = (item: unknown): string | null => {
    if (typeof item === "string") return productName(item);
    if (isAppLevel(item)) return typeof item.role === "string" ? `${productName(item.app)}: ${levelLabel(item.app, item.role)}` : productName(item.app);
    return plainValue(item);
  };
  if (Array.isArray(value)) {
    if (value.length === 0) return "none";
    const said = value.map(one);
    return said.every((item) => item !== null) ? said.join(", ") : null;
  }
  return value === null || value === undefined || value === "" ? "nothing" : one(value);
}

const capitalised = (value: unknown) => {
  const said = plainValue(value);
  return said === null ? null : said.charAt(0).toUpperCase() + said.slice(1);
};

/** Where a stored file came from (`FileSource`), and what a read of one was for (`FileReadPurpose`). */
const SOURCE_WORDS: Readonly<Record<string, string>> = { upload: "Uploaded", url: "Fetched from a link", written: "Written by an assistant", captured: "From an assistant's call" };
const PURPOSE_WORDS: Readonly<Record<string, string>> = { download: "Downloaded", download_url: "Download link made", read: "Opened by an assistant", handle: "Handed to an app", resource: "Opened by an assistant" };

/** A stored id nobody reads, or a technical field: kept for the Details disclosure, never on the row's line. */
function isRawId(key: string, value?: unknown): boolean {
  return !(key in IDENTITY_FIELDS) && (/(^id$|^ids$|Id$|Ids$|^sha256$|^mimeType$)/.test(key) || looksLikeId(value));
}

/** Fields whose value is an id, said as what it means instead. */
const ID_MEANS: Readonly<Record<string, string>> = { replacedBy: "Replaced by a newer invitation" };

type FieldWords = { name: string; say: (value: unknown) => string | null };

/**
 * One field in words: its name (empty when the value says it all) and a function that words one of its values (null
 * when it cannot be named, and is left out), or null when the field stays off the line.
 */
function fieldWords(key: string, value: unknown, app: string | undefined, context: ActivityContext): FieldWords | null {
  if (key in IDENTITY_FIELDS) {
    return { name: IDENTITY_FIELDS[key]!, say: (value) => (typeof value === "string" ? context.names?.get(value) ?? "a person no longer here" : plainValue(value)) };
  }
  if (key in ID_MEANS) return { name: "", say: () => ID_MEANS[key]! };
  if (isRawId(key, value)) return null;
  switch (key) {
    // A file's line leads with its name; how big it is reads as a size, and its type stays in Details.
    case "fileName":
      return { name: "", say: (value) => (typeof value === "string" ? value.replace(/^[0-9a-f]{16,}(?=\.)/i, "Unnamed file") : plainValue(value)) };
    case "size":
      return { name: "", say: (value) => (typeof value === "number" ? formatBytes(value) : plainValue(value)) };
    case "source":
      return { name: typeof value === "string" && SOURCE_WORDS[value] ? "" : "Source", say: (value) => (typeof value === "string" ? SOURCE_WORDS[value] ?? plainName(value) : plainValue(value)) };
    case "purpose":
      return { name: typeof value === "string" && PURPOSE_WORDS[value] ? "" : "Purpose", say: (value) => (typeof value === "string" ? PURPOSE_WORDS[value] ?? plainName(value) : plainValue(value)) };
    case "tool":
      return { name: "Tool", say: (value) => (typeof value === "string" ? plainName(value) : plainValue(value)) };
    case "kept":
      return null;
    case "role":
      return { name: "Level", say: (value) => (typeof value === "string" ? levelLabel(app ?? "", value) : plainValue(value)) };
    case "app":
    case "product":
      return { name: "Product", say: productWords };
    case "requester":
      // The product that read as the person (`standing_read.used`).
      return { name: "Asked by", say: productWords };
    case "op":
      return { name: "Read", say: (value) => (value === "material" ? "one record in full" : value === "find" ? "a search" : plainValue(value)) };
    case "apps":
    case "revokedApps":
      // Products with a level each ("Fennec: Can use") need no heading; a bare list of products does.
      return { name: hasLevels(value) ? "" : key === "apps" ? "Products" : "Products removed", say: productWords };
    case "via":
      return { name: "How", say: (value) => (typeof value === "string" ? VIA_WORDS[value] ?? plainName(value).toLowerCase() : plainValue(value)) };
    case "provider":
      return { name: "Sign-in", say: (value) => (typeof value === "string" ? PROVIDER_WORDS[value] ?? capitalised(value) : plainValue(value)) };
    case "status":
      return { name: "Status", say: capitalised };
    default:
      return { name: plainName(key), say: plainValue };
  }
}

/**
 * The fields a row recorded, each as "Name: was → now" or "Name: value", in words: a level as the level a person
 * reads (`levelLabel`), a product by its name, a person's id as their name, how somebody came in as a sentence, an
 * instant in the page's date format. Stored ids that name nothing a reader knows (an organization, a key, an
 * invitation, a checksum) stay off the line; they are in `activityRawDetails`, for a Details disclosure. A value no
 * words fit (a structure) is left out, never printed as data. Any other field still shows, under its name in words.
 */
export function activityDetails(before: Record<string, unknown> | null, after: Record<string, unknown> | null, context: ActivityContext = {}): string[] {
  const appField = after?.app ?? before?.app ?? context.app;
  const app = typeof appField === "string" ? appField : undefined;
  // A file's name comes first, whatever order the row stored its fields in.
  const fields = Object.entries(after ?? {}).sort(([a], [b]) => Number(b === "fileName") - Number(a === "fileName"));
  return fields.flatMap(([key, value]) => {
    const words = fieldWords(key, value, app, context);
    if (!words) return [];
    const line = (said: string) => (words.name ? `${words.name}: ${said}` : said);
    const now = words.say(value);
    if (now === null) return [];
    const was = before?.[key];
    if (was === undefined) return [line(now)];
    // A field a form sent back as it was is not a change, and listing it buries the one that is.
    if (JSON.stringify(was) === JSON.stringify(value)) return [];
    const then = words.say(was);
    return [line(then === null ? now : `${then} → ${now}`)];
  });
}

/** The stored ids a row recorded, as they are, for whoever is tracing an act. Empty when it recorded none. */
export function activityRawDetails(before: Record<string, unknown> | null, after: Record<string, unknown> | null): string[] {
  const raw = (value: unknown) => (Array.isArray(value) ? value.map(String).join(", ") : String(value));
  return Object.entries(after ?? {}).flatMap(([key, value]) => {
    if (!(key in IDENTITY_FIELDS) && !(key in ID_MEANS) && !isRawId(key, value)) return [];
    const was = before?.[key];
    return [was === undefined || JSON.stringify(was) === JSON.stringify(value) ? `${key}: ${raw(value)}` : `${key}: ${raw(was)} → ${raw(value)}`];
  });
}

/** The identity ids a row's fields point at, for the page to look their names up in one read. */
export function activityIdentityIds(before: Record<string, unknown> | null, after: Record<string, unknown> | null): string[] {
  return [before, after].flatMap((fields) => Object.entries(fields ?? {}).flatMap(([key, value]) => (key in IDENTITY_FIELDS && typeof value === "string" ? [value] : [])));
}
