/**
 * What an install asks a person: which apps, the company's domain, their email. Everything else is worked out, made on
 * the server, or set up in Admin after the first sign-in. A flag, a variable or an answers file gives any of the three
 * ahead of time, and then it is not asked.
 */
import { domainExists, takesMail } from "../../adapters/dns.ts";
import { ADMIN_APP_ID, catalog, plainName } from "../../catalog.ts";
import { loadManifest } from "../../manifest/load.ts";
import { assessSelection, nominalRamGb, type BoxResources, type SelectionAssessment } from "../../sizing/engine.ts";
import { sharedManifest } from "../../stack/ingress-topology.ts";
import { cancelled, type Ask } from "../../term/ask.ts";
import type { Capabilities } from "../../term/capabilities.ts";
import { sentenceList } from "../../term/format.ts";
import { note } from "../../term/json.ts";
import { paint, wrap } from "../../term/render.ts";
import { capacityWithInstalled, type InstalledOnBox } from "./capacity.ts";
import { NO_DOMAIN_HELP, saysNoDomain, validateDomain, validateEmail } from "./steps.ts";

/** Ticked to start with, in this order, as far as the server has room: what a company uses from the first day, and
 * needs nothing for from anybody else. Meetings wants a bigger server, and Phone a number from a carrier. */
const STARTERS: readonly string[] = ["fennec", "pampas", "corsac", "communications", "library"];

export interface Room {
  box: BoxResources;
  installed: InstalledOnBox;
  /** Admin is switched off on this machine (`FOXDEN_DISABLED_PRODUCTS`). */
  noAdmin: boolean;
}

/** What the server would have to carry: the selection and what is there already. */
function carried(ids: readonly string[], { box, installed }: Room): SelectionAssessment {
  const manifests = ids.map((id) => loadManifest(id));
  try {
    return capacityWithInstalled(manifests, box, installed);
  } catch {
    // Arctic's own files name no size this can read: the install says so in its own words once it plans.
    return assessSelection(manifests, box);
  }
}

const fits = (ids: readonly string[], room: Room): boolean => carried(ids, room).verdict !== "refuse";

/** The picked apps with Admin, where people, settings and updates are. An Admin that is here already takes part too:
 * the two are told of each other in the run that adds the app, or nobody could sign in to it. A first app alone goes on
 * without Admin when the server has room for that app only. */
export function withAdmin(ids: readonly string[], room: Room): string[] {
  if (room.noAdmin || ids.includes(ADMIN_APP_ID)) return [...ids];
  const both = [...ids, ADMIN_APP_ID];
  return ids.length === 1 && room.installed.ids.length === 0 && !fits(both, room) && fits(ids, room) ? [...ids] : both;
}

/** The apps ticked to start with. */
export function starters(offered: readonly string[], room: Room): string[] {
  const picked: string[] = [];
  for (const id of STARTERS) if (offered.includes(id) && fits(withAdmin([...picked, id], room), room)) picked.push(id);
  return picked;
}

/** What the server lacks for `ids` and Admin with them, as "8 GB of memory, and this server has 4"; null when it has
 * the room. */
function lacks(ids: readonly string[], room: Room): string | null {
  const sum = carried(withAdmin(ids, room), room);
  if (sum.verdict !== "refuse") return null;
  const { ramGb, vcpu, freeDiskGb } = room.box;
  if (ramGb !== null && sum.totals.ramGb > nominalRamGb(ramGb)) return `${Math.ceil(sum.totals.ramGb)} GB of memory, and this server has ${Math.round(ramGb)}`;
  if (vcpu !== null && sum.totals.vcpu > vcpu) return `${sum.totals.vcpu} processors, and this server has ${vcpu}`;
  if (freeDiskGb !== null && sum.totals.diskGb > freeDiskGb) return `${Math.ceil(sum.totals.diskGb)} GB of free disk, and this server has ${Math.floor(freeDiskGb)}`;
  return "a bigger server";
}

/** Why the server cannot carry `ids`, in one or two sentences, or null when it can. */
export function tooSmall(ids: readonly string[], room: Room): string | null {
  const needs = lacks(ids, room);
  if (needs === null) return null;
  const all = withAdmin(ids, room).filter((id) => id !== ADMIN_APP_ID || !room.installed.ids.includes(id));
  const without = ids.filter((id) => ids.length > 1 && id !== ADMIN_APP_ID && lacks(ids.filter((other) => other !== id), room) === null).map(plainName);
  return `${sentenceList(all.map(plainName))} ${all.length === 1 ? "needs" : "need"} ${needs}. ${
    without.length === 0 ? "Take fewer, or use a bigger server." : `Without ${without.length === 1 ? without[0] : `${without.slice(0, -1).join(", ")} or ${without.at(-1)}`} it fits.`
  }`;
}

/** Why there is no app to pick at all: even the lightest of `offered` is too much. Null when one fits. */
export function nothingFits(offered: readonly string[], room: Room): string | null {
  if (offered.some((id) => lacks([id], room) === null)) return null;
  const weight = (id: string): number => loadManifest(id).sizing.tiers[0]!.adds.ramGb;
  const lightest = [...offered].sort((a, b) => weight(a) - weight(b))[0]!;
  const here = room.installed.ids.map(plainName);
  return `${here.length === 0 ? "no app fits on this server" : `nothing more fits on this server beside ${sentenceList(here)}`}. ${
    here.length === 0 ? `The lightest, ${plainName(lightest)}, needs` : `With ${plainName(lightest)}, the lightest, they need`
  } ${lacks([lightest], room)}.\n  → make it bigger where you rent it, or take a bigger one`;
}

export interface AskInput {
  ask: Ask;
  caps: Capabilities;
}

/** Something to say between two questions, on their line. */
function aside(caps: Capabilities, text: string, role: "warn" | "dim"): void {
  const bar = paint(caps, caps.unicode ? "│" : "|", "dim");
  note(wrap(text, Math.max(40, caps.columns - 4)).map((line) => `${bar}  ${paint(caps, line, role)}`).join("\n"), undefined, caps);
}

/** Which apps: the ones to install, Admin with them. `ticked`: the ones already named, which the server has no room
 * for. Null when the person stopped. */
export async function askApps(o: AskInput & { offered: readonly string[]; room: Room | null; ticked?: readonly string[] }): Promise<string[] | null> {
  const { caps, room } = o;
  // What most companies start with first, then the rest.
  const first = STARTERS.filter((id) => o.offered.includes(id));
  const offered = [...first, ...o.offered.filter((id) => id !== ADMIN_APP_ID && !first.includes(id))];
  const summary = new Map(catalog().map((e) => [e.id, e.summary]));
  const here = room?.installed.ids ?? [];
  if (here.length > 0) aside(caps, `On this server already: ${sentenceList(here.map(plainName))}.`, "dim");
  let ticked = o.ticked ?? (room === null ? first : here.length > 0 ? [] : starters(offered, room));
  if (o.ticked !== undefined && room !== null) aside(caps, tooSmall(o.ticked, room) ?? "", "warn");
  for (;;) {
    const picked = await o.ask.multiselect({
      message: here.length > 0 ? "Which apps do you want to add? (space ticks one, Enter goes on)" : "Which apps do you need? You can add more later. (space ticks one, Enter goes on)",
      options: offered.map((id) => ({ value: id, label: plainName(id), hint: (summary.get(id) ?? "").replace(/\.$/, "") })),
      initialValues: ticked,
    });
    if (cancelled(picked)) return null;
    if (room === null) return picked.includes(ADMIN_APP_ID) ? picked : [...picked, ADMIN_APP_ID];
    const why = tooSmall(picked, room);
    if (why === null) return withAdmin(picked, room);
    aside(caps, why, "warn");
    ticked = picked;
  }
}

/** The names apps answer at, under any domain: `crm`, `forms`, `admin`. */
function appHosts(): Set<string> {
  return new Set(catalog().flatMap((e) => {
    const ingress = e.id === "recall" ? sharedManifest(loadManifest(e.id)).ingress : loadManifest(e.id).ingress;
    return ingress.mode === "shared" ? [ingress.subdomain] : [];
  }));
}

/** The company's domain however it was typed or pasted: `https://www.Acme.com/about`, `crm.acme.com`, `ada@acme.com`. */
export function domainFrom(typed: string): string {
  const text = typed.trim();
  let host = text.toLowerCase();
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`).hostname;
  } catch {
    // Not an address of any kind: `validateDomain` says what is wrong with it.
  }
  host = host.replace(/\.$/, "");
  const [first, ...rest] = host.split(".");
  return rest.length >= 2 && (first === "www" || appHosts().has(first!)) ? rest.join(".") : host;
}

export interface DomainDeps {
  /** Whether anybody runs this domain; null when that could not be asked. */
  exists?: (domain: string) => Promise<boolean | null>;
}

/** The company's domain. `free`: Codefox gives out free addresses, so having none is an answer too, and is `""`. Null
 * when the person stopped. */
export async function askDomain(o: AskInput & DomainDeps & { free: boolean; initial?: string }): Promise<string | null> {
  let { initial } = o;
  for (;;) {
    const typed = await o.ask.text({
      message: o.free ? "What is your company's domain? (none yet? type none, and Codefox gives you a free address)" : "What is your company's domain? Each app gets an address under it.",
      placeholder: "example.com",
      ...(initial !== undefined ? { initialValue: initial } : {}),
      validate: (v) => (v.trim() === "" ? "Type the domain, like example.com. None yet? Type none." : saysNoDomain(v) ? (o.free ? undefined : NO_DOMAIN_HELP) : (validateDomain(domainFrom(v)) ?? undefined)),
    });
    if (cancelled(typed)) return null;
    if (saysNoDomain(typed)) return "";
    const domain = domainFrom(typed);
    if ((await (o.exists ?? domainExists)(domain)) !== false) return domain;
    aside(o.caps, `Nobody has registered ${domain}, as far as the internet knows. Is it spelled right? (One bought in the last hour may not show yet.)`, "warn");
    const sure = await o.ask.confirm({ message: `Use ${domain} all the same?`, initialValue: false });
    if (cancelled(sure)) return null;
    if (sure === true) return domain;
    initial = typed;
  }
}

export interface EmailDeps {
  /** Whether mail can reach this domain at all; null when that could not be asked. */
  reachable?: (domain: string) => Promise<boolean | null>;
}

/** The owner's email. `refuse`: why this install cannot have an address as its owner. Null when the person stopped. */
export async function askEmail(o: AskInput & EmailDeps & { initial?: string; refuse: (email: string) => string | null }): Promise<string | null> {
  let initial = o.initial;
  for (;;) {
    const typed = await o.ask.text({
      message: "Your email address? You become the owner, and invite the others.",
      placeholder: "you@example.com",
      ...(initial !== undefined ? { initialValue: initial } : {}),
      validate: (v) => validateEmail(v.trim()) ?? o.refuse(v.trim()) ?? undefined,
    });
    if (cancelled(typed)) return null;
    const email = typed.trim();
    const at = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
    // Certificates are asked for in this name too, and a domain that does not exist has every one of them refused.
    if ((await (o.reachable ?? takesMail)(at)) !== false) return email;
    aside(o.caps, `No mail can reach ${at}. Is the address spelled right?`, "warn");
    const sure = await o.ask.confirm({ message: `Use ${email} all the same?`, initialValue: false });
    if (cancelled(sure)) return null;
    if (sure === true) return email;
    initial = email;
  }
}
