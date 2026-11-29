import { CONTROL_OPS, type ControlOp } from "./contract";

/**
 * What an Owner may ask the server to do from the console, and how a form becomes an operation's parameters. Pure:
 * the control service checks everything again on the box (it is the gate), and this only keeps a mistyped form
 * from ever reaching it and decides what the activity log may say. A secret is never written to the log.
 */

/** The shared facts a form on Connections or Sign-in may set, and whether each is a secret. */
export const WEB_SUITE_FACTS: Readonly<Record<string, { secret: boolean; label: string }>> = {
  GOOGLE_CLIENT_ID: { secret: false, label: "Google client ID" },
  GOOGLE_CLIENT_SECRET: { secret: true, label: "Google client secret" },
  ENTRA_CLIENT_ID: { secret: false, label: "Microsoft client ID" },
  ENTRA_CLIENT_SECRET: { secret: true, label: "Microsoft client secret" },
  ENTRA_ALLOWED_TENANTS: { secret: false, label: "Microsoft tenants" },
  ALLOWED_EMAIL_DOMAINS: { secret: false, label: "Sign-in domains" },
};

export class OpRefused extends Error {}

export interface BuiltOp {
  op: ControlOp;
  /**
   * The key the activity log stores the asking under (`lib/activity-words.ts` holds its words). Always
   * `..._requested`: the entry is written when the job starts, so it says what was asked for and never that it
   * was done. The entry written when the job ends is `endedAction`'s.
   */
  action: string;
  params: Record<string, unknown>;
  /** What the activity log records: the operation's parameters with every secret replaced by the word "set". */
  logged: Record<string, unknown>;
  /** What the person is told while it runs. */
  doing: string;
}

/** The key of the entry written when a job ends, from the key it was asked under: `..._finished` or `..._failed`. */
export function endedAction(asked: string, state: "done" | "failed"): string | null {
  return /_requested$/.test(asked) ? asked.replace(/_requested$/, state === "done" ? "_finished" : "_failed") : null;
}

const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

/**
 * Where Admin itself answers once the suite has moved to `domain` (`domain-set`): its own name, the first label
 * of the address the console is open at, under the new domain, over https. The page that asked for the move is
 * still on the old address, which stops answering, so it has to know where to go. Null when the console is not
 * open at a name that moves (an IP address, localhost) or the domain is not one.
 */
export function movedAdminOrigin(hostname: string, domain: string): string | null {
  const name = domain.trim().toLowerCase();
  const host = hostname.trim().toLowerCase();
  const label = host.split(".")[0] ?? "";
  if (!DOMAIN.test(name) || !host.includes(".") || /^[0-9.]+$/.test(host) || !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) return null;
  return `https://${label}.${name}`;
}

/** A product named by a form: one this server has, or "all" where the operation takes every product. */
function product(form: FormData, products: readonly string[], all: boolean): string {
  const id = text(form, "product");
  if (all && id === "all") return id;
  if (!products.includes(id)) throw new OpRefused("That is not a product on this server.");
  return id;
}

/**
 * The operation a submitted form asks for. `products` is the list the control service reported, `names` says each
 * product's name for the sentence the person reads.
 */
export function buildOp(form: FormData, products: readonly string[], name: (id: string) => string): BuiltOp {
  const op = text(form, "op") as ControlOp;
  if (!CONTROL_OPS.includes(op)) throw new OpRefused("That is not something Admin can ask the server to do.");
  switch (op) {
    case "suite-set": {
      const values: Record<string, string> = {};
      const logged: Record<string, string> = {};
      for (const [key, fact] of Object.entries(WEB_SUITE_FACTS)) {
        const value = text(form, `fact:${key}`);
        if (!value) continue;
        if (/[\r\n]/.test(value)) throw new OpRefused(`${fact.label} must be on one line.`);
        values[key] = value;
        logged[key] = fact.secret ? "set" : value;
      }
      if (Object.keys(values).length === 0) throw new OpRefused("Fill in at least one field.");
      const pair = (id: string, secret: string, what: string) => {
        if (Boolean(values[id]) !== Boolean(values[secret])) throw new OpRefused(`${what} needs both its client ID and its secret.`);
      };
      pair("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "Google");
      pair("ENTRA_CLIENT_ID", "ENTRA_CLIENT_SECRET", "Microsoft");
      // `force` replaces a value a product already holds: what "Change" means. Without it the server only fills
      // blanks, which is what a first setup wants (a box set up by hand keeps what it has).
      const force = text(form, "force") === "true";
      return { op, action: "server.setting_change_requested", params: { values, ...(force ? { force } : {}) }, logged: { values: logged, ...(force ? { force } : {}) }, doing: "Saving, and restarting the products that use it." };
    }
    case "email-set": {
      const apiKey = text(form, "apiKey");
      const from = text(form, "from");
      if (!apiKey && !from) throw new OpRefused("Give the sender's address, the provider's key, or both.");
      if (from && !/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$|^[^<>]+<[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+>$/.test(from)) throw new OpRefused("The sender should be an address, such as hello@company.com.");
      return { op, action: "server.email_change_requested", params: { ...(apiKey ? { apiKey } : {}), ...(from ? { from } : {}) }, logged: { ...(apiKey ? { apiKey: "set" } : {}), ...(from ? { from } : {}) }, doing: "Saving the sender, and restarting the products that send email." };
    }
    case "domain-set": {
      const domain = text(form, "domain").toLowerCase();
      if (!DOMAIN.test(domain)) throw new OpRefused("That does not look like a domain. Use one such as company.com.");
      return { op, action: "server.domain_change_requested", params: { domain }, logged: { domain }, doing: `Moving every product to ${domain}. Admin restarts too, and this page comes back by itself.` };
    }
    case "link-set":
      return { op, action: "server.links_requested", params: {}, logged: {}, doing: "Connecting your products to each other, and restarting the ones that change." };
    case "restart": {
      const id = product(form, products, false);
      return { op, action: "server.restart_requested", params: { product: id }, logged: { product: id }, doing: `Restarting ${name(id)}. It is back in a minute or two.` };
    }
    case "update": {
      const id = product(form, products, true);
      return { op, action: "server.update_requested", params: { product: id }, logged: { product: id }, doing: id === "all" ? "Updating every product, one after another." : `Updating ${name(id)}. It restarts, and is back in a minute or two.` };
    }
    case "update-auto": {
      const id = product(form, products, false);
      const on = text(form, "on") === "true";
      return { op, action: "server.auto_update_requested", params: { product: id, on }, logged: { product: id, on }, doing: `Turning automatic updates ${on ? "on" : "off"} for ${name(id)}.` };
    }
    case "backup-run": {
      const id = product(form, products, true);
      return { op, action: "server.backup_requested", params: { product: id }, logged: { product: id }, doing: id === "all" ? "Backing up every product." : `Backing up ${name(id)}.` };
    }
    case "people-to-admin": {
      const id = product(form, products, false);
      return { op, action: "server.people_handover_requested", params: { product: id }, logged: { product: id }, doing: `Handing ${name(id)}'s people to Admin, and restarting it.` };
    }
    case "backup-offsite-set": {
      // A typed destination, never a remote string: a provider from a short list, a bucket, and the key that may
      // write to it. The server checks every field again and is the gate.
      const provider = text(form, "provider");
      if (provider !== "s3" && provider !== "b2") throw new OpRefused("Choose where the copies go: S3 or Backblaze B2.");
      const bucket = text(form, "bucket");
      if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) throw new OpRefused("That does not look like a bucket name. Use lower-case letters, digits, dots and hyphens.");
      const prefix = text(form, "prefix");
      if (prefix && !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,120}$/.test(prefix)) throw new OpRefused("The folder may hold letters, digits, dots, hyphens and slashes.");
      const endpoint = text(form, "endpoint");
      if (endpoint && !/^https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?\/?$/i.test(endpoint)) throw new OpRefused("The endpoint is an https address, such as https://s3.eu-central-1.amazonaws.com.");
      const region = text(form, "region");
      if (region && !/^[a-z0-9-]{1,40}$/.test(region)) throw new OpRefused("That does not look like a region.");
      const accessKeyId = text(form, "accessKeyId");
      const secretAccessKey = text(form, "secretAccessKey");
      if (!accessKeyId || !secretAccessKey) throw new OpRefused("Give the key's ID and its secret.");
      if (/\s/.test(accessKeyId) || /[\r\n]/.test(secretAccessKey)) throw new OpRefused("The key must be on one line, with no spaces in its ID.");
      const where = { provider, bucket, ...(prefix ? { prefix } : {}), ...(endpoint ? { endpoint } : {}), ...(region ? { region } : {}) };
      // `force` also re-points a product whose destination somebody set by hand: what "Change" means.
      const force = text(form, "force") === "true";
      return { op, action: "server.backup_offsite_requested", params: { ...where, accessKeyId, secretAccessKey, ...(force ? { force } : {}) }, logged: { ...where, accessKeyId: "set", secretAccessKey: "set", ...(force ? { force } : {}) }, doing: "Checking the bucket, then setting where a copy of every backup goes." };
    }
    case "backup-offsite-clear":
      return { op, action: "server.backup_offsite_clear_requested", params: {}, logged: {}, doing: "Stopping the off-site copy. Backups stay on this server." };
    case "product-add": {
      // A product the server does not have yet, so it is not in the installed list: the server decides whether it
      // fits and says why when it does not.
      const id = text(form, "product");
      if (!/^[a-z]{2,24}$/.test(id) || products.includes(id)) throw new OpRefused("That product is already on this server, or is not one Admin knows.");
      return { op, action: "server.product_add_requested", params: { product: id }, logged: { product: id }, doing: `Installing ${name(id)}. This takes a few minutes.` };
    }
    case "captcha-set": {
      // A product's captcha provider and its two keys, saved together and followed by a restart, so the product never
      // starts holding only some of them. The secret goes to the server and nowhere else: never into the log.
      const id = product(form, products, false);
      const provider = text(form, "provider");
      if (provider !== "turnstile" && provider !== "hcaptcha") throw new OpRefused("Choose Cloudflare Turnstile or hCaptcha.");
      const siteKey = text(form, "siteKey");
      const secret = text(form, "secret");
      if (!siteKey || !secret) throw new OpRefused("Paste both the site key and the secret key.");
      const plain = /^[A-Za-z0-9_.-]{1,200}$/;
      if (!plain.test(siteKey) || !plain.test(secret)) throw new OpRefused("A key is one line of letters and numbers, with no spaces.");
      return { op, action: "server.captcha_save_requested", params: { product: id, provider, siteKey, secret }, logged: { product: id, provider, siteKey, secret: "set" }, doing: `Saving the captcha keys for ${name(id)}, then restarting it.` };
    }
    case "captcha-clear": {
      const id = product(form, products, false);
      return { op, action: "server.captcha_clear_requested", params: { product: id }, logged: { product: id }, doing: `Removing the captcha keys from ${name(id)}, then restarting it.` };
    }
    case "config-set":
    case "config-unset": {
      // One of a product's own server settings (`foxden config`). The name is checked by shape here and against
      // the product's own list on the server, which also refuses the keys that are never set from the web. The
      // value is never written to the activity log, secret or not: a web address or a phone number is still theirs.
      const id = product(form, products, false);
      const key = text(form, "key");
      if (!/^[A-Z][A-Z0-9_]{1,80}$/.test(key)) throw new OpRefused("That is not the name of a setting.");
      if (op === "config-unset") return { op, action: "server.setting_clear_requested", params: { product: id, key }, logged: { product: id, key }, doing: `Clearing ${key} for ${name(id)}.` };
      const value = String(form.get("value") ?? "");
      if (!value.trim()) throw new OpRefused("Give a value, or clear the setting instead.");
      if (/[\r\n]/.test(value)) throw new OpRefused("The value must be on one line.");
      return { op, action: "server.setting_save_requested", params: { product: id, key, value: value.trim() }, logged: { product: id, key, value: "set" }, doing: `Saving ${key} for ${name(id)}.` };
    }
    default:
      throw new OpRefused("That is not something Admin can ask the server to do yet.");
  }
}
