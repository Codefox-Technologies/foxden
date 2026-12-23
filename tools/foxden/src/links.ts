/**
 * Product-to-product links, wired from one box key.
 *
 * The data links between products used to be a secret pasted by hand into two
 * `.env` files. Each is now derived from one box key, kept once in an owner-only
 * file on the box, and written only into the two products that use it, under the
 * key names those products read. An operator who set either end by hand keeps it,
 * and a product cannot tell a derived value from a pasted one.
 *
 * The derivation is HKDF-SHA256 (RFC 5869) over the box key, with one info
 * string per link, named for the direction the signed traffic flows
 * (`arctic->fennec`), so no two links, and no two directions, share a secret.
 * The box key never leaves the box; the products see only their own link's
 * secret. This is deliberately not `packages/shared`'s `deriveSubkey` (the
 * `CODEFOX_BOX_KEY` of `suite.env`, which a product computes itself): that is a
 * different root with golden vectors Admin depends on, and a link written here
 * is an explicit key, which `suiteLink` already lets win.
 *
 * `fennec->corsac` and `corsac-activity->fennec` differ in one way: Corsac's end
 * is not a value it compares but one its worker turns into rows at start, a
 * service agent with this key's digest and a webhook with this secret
 * (`products/corsac/lib/api/fennec-link.ts`). Corsac has no other way to name
 * who is calling.
 *
 * `pampas->fennec` (website leads) is written like the rest: Pampas reads its half as an env pairing
 * (`FENNEC_WEBSITE_SECRET`), and a pairing an Owner made in Pampas' Settings still wins there.
 *
 * Pure but for `ensureBoxKey`, which takes the box's files as a port. Never
 * logs, returns in a report, or puts in a message a secret's value.
 */
import { hkdfSync, randomBytes } from "node:crypto";
import { originFor } from "@codefox/shared/apps/registry.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { linksByScheme } from "@codefox/shared/env/links.ts";
import type { SeedOp } from "./env/seed.ts";
import { MANIFEST_IDS } from "./manifest/load.ts";

/** Where the box key lives. 0600, written once, never rewritten by foxden. */
export const BOX_KEY_PATH = "/etc/foxden/box.key";

/** The HKDF salt: fixed and public. It versions the scheme; the box key is the secret. */
const SALT = "foxden/links/v1";

export interface LinkSpec {
  /** The direction the signed traffic flows, `<sender>-><receiver>`. Also the HKDF info string, so it never changes. */
  id: string;
  from: string;
  to: string;
  /** Product id → the `.env` key that product reads this link's secret from. */
  keys: Readonly<Record<string, string>>;
  /** Where the sender posts, so the link works without a second paste: the sender's key, the path on the receiver. */
  url?: { key: string; path: string };
  /** Put before the derived value where the receiver's format wants one (`csk_`, `whsec_`). Public, not part of the HKDF. */
  prefix?: string;
  /** The end an operator sets alone: a hand-set value here beside a blank other end is a choice, not two ends that differ. */
  handSetEnd?: string;
  /** The receiver's end is written by `init` even with no sender on the box (`packages/shared/src/env/links.ts`). */
  receiverAlone?: boolean;
}

/**
 * The links this derivation mints: the `box-key-file` rows of the one table (`packages/shared/src/env/links.ts`),
 * which says which link exists, between which products and under which keys. Only the derivation below is this
 * file's; a row written here instead fails `tests/unit/link-table.test.ts`. Only the rows between products this
 * binary carries: every row in Codefox's own build, and in the public copy every row but those of a product held back
 * until its launch (manifest/load.ts UNTIL_LAUNCH), so no command lists a link to a product it cannot install.
 */
export const LINKS: readonly LinkSpec[] = linksByScheme("box-key-file").filter((l) => MANIFEST_IDS.includes(l.from) && MANIFEST_IDS.includes(l.to));

/** One link's secret: 32 bytes of HKDF output, base64url (43 characters, clear of the suite's 32-character floor), after any prefix. */
export function deriveLinkSecret(boxKey: string, link: LinkSpec): string {
  if (boxKey.trim() === "") throw new Error("foxden: the server key is empty");
  return (link.prefix ?? "") + Buffer.from(hkdfSync("sha256", boxKey, SALT, link.id, 32)).toString("base64url");
}

/** A product as the planner sees it: its effective `.env` values (quotes and comments already stripped). */
export interface LinkProduct {
  id: string;
  env: Readonly<Record<string, string>>;
  /** Its public origin (`https://crm.example.com`), when known: what a sender's URL is built from. */
  origin: string | null;
}

export type LinkState =
  /** Both ends already hold the derived secret. */
  | "wired"
  /** This run writes the derived secret into the end or ends that lacked it. */
  | "written"
  /** Both ends hold the same value foxden did not derive: set by hand, left alone. */
  | "operator"
  /** The ends disagree, or one is blank beside a hand-set one: left alone, and worth a look. */
  | "mismatch"
  /** The other product is not on this box. */
  | "unpaired"
  /** Both products are here, and this run was told to wire other links only (`--only`). */
  | "skipped"
  /** The secrets are (or will be) in place, but the sender has no address for the receiver, so nothing reaches it. */
  | "no-origin";

export interface LinkReport {
  id: string;
  from: string;
  to: string;
  state: LinkState;
  /** Env key names this run writes, by product. Never values. */
  writes: Record<string, string[]>;
}

export interface LinkPlan {
  ops: Map<string, SeedOp[]>;
  reports: LinkReport[];
}

/**
 * What wiring writes, by product id, and a report per link.
 *
 * Per link: derive the secret, then look at the two ends. Blank ends are filled; ends already holding the derived
 * value are left; an end holding anything else is somebody's choice and the whole link is left as it is, because
 * filling the other end would break a pair that works. `force` is the one way past that, and rewrites both ends. A
 * sender's URL is written only while blank (or under `force`), and only for a link foxden wires, so a hand-set pair is
 * never given a half foxden chose.
 */
export function planLinks(boxKey: string, products: readonly LinkProduct[], opts: { force?: boolean; only?: readonly string[] } = {}): LinkPlan {
  const force = opts.force === true;
  const byId = new Map(products.map((p) => [p.id, p]));
  const ops = new Map<string, SeedOp[]>();
  const reports: LinkReport[] = [];
  const add = (id: string, op: SeedOp, report: LinkReport): void => {
    ops.set(id, [...(ops.get(id) ?? []), op]);
    (report.writes[id] ??= []).push(op.key);
  };
  for (const link of LINKS) {
    const report: LinkReport = { id: link.id, from: link.from, to: link.to, state: "unpaired", writes: {} };
    reports.push(report);
    const sender = byId.get(link.from);
    const receiver = byId.get(link.to);
    if (!sender || !receiver) continue;
    // `only` names the links this run may write: the rest are reported and left exactly as they are, so wiring one
    // pair never switches on another (a files link moves a product's storage to Library).
    if (opts.only && !opts.only.includes(link.id)) {
      report.state = "skipped";
      continue;
    }
    const secret = deriveLinkSecret(boxKey, link);
    const held = [sender, receiver].map((p) => ({ product: p, key: link.keys[p.id]!, value: (p.env[link.keys[p.id]!] ?? "").trim() }));
    const foreign = held.filter((h) => h.value !== "" && h.value !== secret);
    if (foreign.length > 0 && !force) {
      const alone = foreign.length === 1 && foreign[0]!.product.id === link.handSetEnd && held.some((h) => h.value === "");
      report.state = alone || held.every((h) => h.value === foreign[0]!.value) ? "operator" : "mismatch";
      continue;
    }
    for (const h of held) if (h.value !== secret) add(h.product.id, { key: h.key, value: secret }, report);
    if (link.url && receiver.origin) {
      const url = `${receiver.origin.replace(/\/+$/, "")}${link.url.path}`;
      const current = (sender.env[link.url.key] ?? "").trim();
      if (current === "" || (force && current !== url)) add(sender.id, { key: link.url.key, value: url }, report);
    }
    // Matching secrets reach nothing while the sender has no address for the receiver: the URL key, or the receiver's
    // origin (its own `<APP>_ORIGIN`, or the apex). Admin's link report judges the same (`linkEndReady`). Only a link
    // with nothing to write is judged: `init` writes the origins beside the secrets, after this plan.
    const reaches = link.url ? (sender.env[link.url.key] ?? "").trim() !== "" : originFor(link.to as AppId, sender.env) !== null;
    report.state = Object.keys(report.writes).length > 0 ? "written" : reaches ? "wired" : "no-origin";
  }
  return { ops, reports };
}

/** The slice of a filesystem `ensureBoxKey` needs: `ExecContext` and `FsPort` both fit once adapted. */
export interface BoxKeyIo {
  read(path: string): Promise<string | null>;
  write(path: string, content: string, mode: number): Promise<void>;
  mkdir(path: string): Promise<void>;
}

/** The box key: read if the file exists, else made (256 random bits, hex) and written 0600. Idempotent. */
export async function ensureBoxKey(io: BoxKeyIo, path: string = BOX_KEY_PATH): Promise<{ key: string; created: boolean }> {
  const held = (await io.read(path))?.trim();
  if (held) return { key: held, created: false };
  const key = randomBytes(32).toString("hex");
  await io.mkdir(path.slice(0, path.lastIndexOf("/")));
  await io.write(path, `${key}\n`, 0o600);
  return { key, created: true };
}

/** Whether `id` is one end of any link. */
export function inAnyLink(id: string): boolean {
  return LINKS.some((l) => l.from === id || l.to === id);
}
