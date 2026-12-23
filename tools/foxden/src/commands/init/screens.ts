/**
 * The two screens around the work: what is about to happen, before the one yes; and, once it is up, where the apps are,
 * what to keep, and the link that signs the owner in. That link is the last line, where it is still on the screen.
 * Everything else an owner may want next (email, Google or Microsoft, AI, a copy of the backups elsewhere) is in Admin.
 */
import { plainName } from "../../catalog.ts";
import type { Capabilities } from "../../term/capabilities.ts";
import { formatDuration, sentenceList } from "../../term/format.ts";
import { columns, paint, symbol, wrap } from "../../term/render.ts";
import { INTERNAL_ROOT_PATH } from "../../stack/internal-trust.ts";
import type { Handover, HandoverProduct } from "./handover.ts";
import { ADMIN_PRODUCT_ID } from "./select-products.ts";

export interface Planned {
  id: string;
  url: string;
}

/** The apps somebody picked, then Admin, which came with them. */
const adminLast = <T extends { id: string }>(apps: readonly T[]): T[] => [...apps.filter((a) => a.id !== ADMIN_PRODUCT_ID), ...apps.filter((a) => a.id === ADMIN_PRODUCT_ID)];

/** Each app and its address. Nobody picked Admin, so it says what it is for. */
function addresses(caps: Capabilities, apps: readonly Planned[]): string[] {
  return columns(adminLast(apps).map((a) => [`  ${plainName(a.id)}`, paint(caps, a.url, "url"), a.id === ADMIN_PRODUCT_ID ? paint(caps, "people, sign-in and settings", "dim") : ""]), caps.columns);
}

/** What an install does to the server: its first apps, more of them, or one that is there over itself. */
export type Doing = "first" | "more" | "again";

/** What `yes` starts, in a few lines. Apps that are there already hear of new ones, and restart to read it. `record`: the DNS record to make, when it is not there yet. */
export function renderSummary(caps: Capabilities, o: { host: string; apps: readonly Planned[]; doing: Doing; record: readonly string[] }): string[] {
  const minutes = Math.max(5, o.apps.length + 1);
  return [
    "",
    paint(caps, `${{ first: "To be installed on", more: "To be added to", again: "To be installed again on" }[o.doing]} ${o.host}:`, "heading"),
    "",
    ...addresses(caps, o.apps),
    "",
    ...wrap(
      `${{
        first: "It also sets up Docker, a firewall, certificates and nightly backups.",
        more: "The apps already here restart once, for a few seconds.",
        again: "What it holds and how it is set stay as they are. It restarts once.",
      }[o.doing]} It takes about ${minutes} minutes.`,
      caps.columns,
    ),
    ...(o.record.length === 0 ? [] : ["", ...o.record, paint(caps, "You can make it while the apps are being installed.", "dim")]),
    "",
  ];
}

/** An address that did not answer: why that usually is, and what to do. */
function notYet(caps: Capabilities, late: readonly HandoverProduct[], all: number, tlsMode: Handover["tlsMode"], record: readonly string[]): string[] {
  const warn = paint(caps, symbol(caps, "warn"), "warn");
  const said = (first: string, ...more: string[]): string[] => [...wrap(`${warn} ${first}`, caps.columns, 2), ...more.flatMap((line) => wrap(`  ${line}`, caps.columns))];
  if (tlsMode === "internal") {
    return said(
      "These addresses are for your own network. Two things make them open in a browser there:",
      "1. each name points at this server in your network's DNS",
      `2. each computer trusts this server's own certificate, the file ${INTERNAL_ROOT_PATH}`,
    );
  }
  if (record.length > 0) {
    return [
      ...said("The addresses open once the DNS record is there. Nothing else is left to do on this server."),
      "",
      ...record.map((l) => (l === "" ? l : `  ${l}`)),
      paint(caps, "  → foxden settings domain <domain>   if it should be another domain", "dim"),
    ];
  }
  return [
    ...said(
      `${late.length === all ? "The addresses do not" : `${sentenceList(late.map((p) => plainName(p.id)))} ${late.length === 1 ? "does" : "do"} not`} answer yet: a certificate can take a few minutes.`,
      "If that lasts, ports 80 and 443 are closed in front of the server: your provider's firewall page opens them.",
    ),
    paint(caps, "  → foxden status   says when they answer, or what is in the way", "dim"),
  ];
}

/** The end. `person`: somebody is reading it; the log a script keeps gets the command that shows the sign-in link, not
 * the link. `record`: the DNS record, when it was still missing. `only`: the apps this was about, when Admin took part
 * without being installed. */
export function renderDone(caps: Capabilities, handover: Handover, o: { host: string; person: boolean; record: readonly string[]; only?: readonly string[] }): string[] {
  const { host, record, only } = o;
  const products = handover.products.filter((p) => only === undefined || only.includes(p.id));
  // An app added beside Admin has no way in of its own: people reach it through Admin, once it is given to them.
  const added = handover.joinedLater !== undefined && handover.joinedLater.length > 0;
  const front = products.find((p) => p.id === ADMIN_PRODUCT_ID) ?? products.find((p) => p.throughAdmin !== true && p.signIn.setupUrl !== undefined);
  const late = products.filter((p) => p.tls === false);
  const lines = [
    `${paint(caps, symbol(caps, "ok"), "ok")} ${paint(caps, `${sentenceList(adminLast(products).map((p) => plainName(p.id)))} ${products.length === 1 ? "is" : "are"} installed on ${host}`, "heading")}${paint(caps, `   ${formatDuration(handover.elapsedMs)}`, "dim")}`,
    "",
    ...addresses(caps, products),
    "",
  ];
  if (late.length > 0) lines.push(...notYet(caps, late, products.length, handover.tlsMode, record), "");

  // A password of the server's own in front of an app: made here, kept only as a hash, so this is the one place it shows.
  for (const p of products) {
    const { basicAuthUser, madePassword } = p.signIn;
    if (basicAuthUser === null) continue;
    lines.push(`  ${plainName(p.id)} asks for a name and a password of its own first: ${paint(caps, basicAuthUser, "accent")}${madePassword === undefined ? ", and the one you gave" : ` and ${paint(caps, madePassword, "accent")}`}`);
    if (madePassword !== undefined) lines.push(paint(caps, "  Write it down: it is not kept anywhere.", "warn"));
    lines.push("");
  }

  lines.push(
    ...wrap(`  Every app is backed up each night, on this server. Keep a ${added ? "new " : ""}copy of ${paint(caps, "/etc/foxden", "heading")} and ${paint(caps, "/opt/*/.env", "heading")} somewhere else: they hold the keys, and without them no backup can be opened on another server.`, caps.columns),
  );
  if (added) {
    const admin = handover.products.find((p) => p.id === ADMIN_PRODUCT_ID)?.url;
    lines.push("", `  Now give ${sentenceList(handover.joinedLater!)} to your people, yourself included, in Admin:`, ...(admin === undefined ? [] : [`  ${paint(caps, `${admin}/people`, "url")}`]));
  } else if (front?.signIn.setupUrl !== undefined && !o.person) {
    lines.push("", "  To sign in as the owner:", paint(caps, "  → foxden admin   shows the link, on this server", "dim"));
  } else if (front?.signIn.setupUrl !== undefined) {
    lines.push(
      "",
      ...wrap(
        `  ${front.tls === false ? "Once that address opens, use this link." : "Now open this link."} It signs you in as the owner${front.id === ADMIN_PRODUCT_ID ? ", and Admin shows what comes next" : ""}. Keep it to yourself.`,
        caps.columns,
      ),
      `  ${paint(caps, front.signIn.setupUrl, "accent")}`,
    );
  } else if (front !== undefined) lines.push("", `  Sign in at ${paint(caps, front.url, "url")}`);
  return lines;
}
