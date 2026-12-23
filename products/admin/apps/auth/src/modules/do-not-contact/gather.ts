import {
  DO_NOT_CONTACT_PRODUCTS,
  type DoNotContactAnswer,
  type DoNotContactProduct,
  type Refusal,
} from "@codefox/shared/contracts/do-not-contact.ts";

/**
 * Nothing here decides who may be contacted. A refusal keeps its scope: "not for this client" never counts as
 * a no from everybody. A product that was not read, or not read whole, is never said to be missing a refusal.
 */

export type Medium = "email" | "phone" | "whatsapp";
export const MEDIA: readonly Medium[] = ["email", "phone", "whatsapp"];

/** Each of these is "not read", which is not "no refusals". */
export type NotRead = "not_installed" | "not_connected" | "too_old" | "no_answer";
export type ProductRead = { app: DoNotContactProduct } & ({ answer: DoNotContactAnswer } | { notRead: NotRead });

export type HeldRefusal = Refusal & { app: DoNotContactProduct };

/**
 * `allowed`: it allowed contact again. `part`: it refuses only part (one client, one sequence, sales calls).
 * `missing`: its list does not have the address.
 */
export type Difference = { app: DoNotContactProduct; how: "allowed" | "part" | "missing" };

export interface RefusedAddress {
  medium: Medium;
  address: string;
  refusals: HeldRefusal[];
  differs: Difference[];
}

/** WhatsApp has one, so nothing can disagree with it. */
const KEEPS: Record<DoNotContactProduct, readonly Medium[]> = {
  fennec: ["email", "phone"],
  cape: ["phone"],
  growth: ["email", "whatsapp"],
};

const WHOLE: Record<Medium, readonly Refusal["channels"][number][]> = {
  email: ["email.marketing", "email.direct"],
  phone: ["phone"],
  whatsapp: ["whatsapp"],
};

export const mediumOf = (refusal: Refusal): Medium => refusal.channels[0]!.split(".")[0] as Medium;

/** A no from the whole company to the whole medium: the only kind another product can be said to lack. */
const isWhole = (refusal: Refusal, medium: Medium) => refusal.scope.kind === "company" && WHOLE[medium].every((channel) => refusal.channels.includes(channel));

export function gather(reads: readonly ProductRead[]): RefusedAddress[] {
  const held = new Map<string, { medium: Medium; address: string; all: HeldRefusal[] }>();
  for (const read of reads) {
    if (!("answer" in read)) continue;
    for (const refusal of read.answer.entries) {
      const medium = mediumOf(refusal);
      const key = `${medium} ${refusal.address}`;
      let at = held.get(key);
      if (!at) held.set(key, (at = { medium, address: refusal.address, all: [] }));
      at.all.push({ ...refusal, app: read.app });
    }
  }
  const whole = new Set(reads.flatMap((read) => ("answer" in read && read.answer.total <= read.answer.entries.length ? [read.app] : [])));

  const out: RefusedAddress[] = [];
  for (const { medium, address, all } of held.values()) {
    const live = all.filter((r) => r.liftedAt === null);
    if (!live.length) continue;
    const lifted = all.filter((r) => r.liftedAt !== null && !live.some((l) => l.app === r.app));
    const differs: Difference[] = [];
    if (live.some((r) => isWhole(r, medium))) {
      for (const app of DO_NOT_CONTACT_PRODUCTS) {
        if (!KEEPS[app].includes(medium)) continue;
        const own = live.filter((r) => r.app === app);
        if (own.some((r) => isWhole(r, medium))) continue;
        if (own.length) differs.push({ app, how: "part" });
        else if (lifted.some((r) => r.app === app)) differs.push({ app, how: "allowed" });
        else if (whole.has(app)) differs.push({ app, how: "missing" });
      }
    }
    out.push({ medium, address, refusals: [...live, ...lifted], differs });
  }
  const newest = (a: RefusedAddress) => a.refusals.reduce((max, r) => (r.liftedAt === null && r.at !== null && r.at > max ? r.at : max), "");
  return out
    .map((a) => ({ a, at: newest(a) }))
    .sort((x, y) => (x.at === y.at ? 0 : x.at < y.at ? 1 : -1))
    .map(({ a }) => a);
}

/** A no to the sales email alone lets their marketing email go on. */
const MAILS_BOTH: readonly DoNotContactProduct[] = [
  "growth",
];

/**
 * Null when that product's list was not read whole: an address could be on it for all email without this page
 * knowing.
 */
export function mayStillGetMarketing(reads: readonly ProductRead[], list: readonly RefusedAddress[]): RefusedAddress[] | null {
  const read = reads.find((r) => MAILS_BOTH.includes(r.app));
  if (!read || !("answer" in read) || read.answer.total > read.answer.entries.length) return null;
  const said = (r: Refusal) => r.channels.every((c) => c === "email.direct")
    && (r.reason === "read_by_ai" || r.reason === "unverified" || (r.reason === "asked" && r.scope.kind === "company" && r.recordedBy === null));
  return list.filter((a) => {
    const own = a.refusals.filter((r) => r.app === read.app && r.liftedAt === null);
    return own.some(said) && !own.some((r) => r.channels.includes("email.marketing"));
  });
}

export interface Narrowing {
  app?: DoNotContactProduct;
  medium?: Medium;
  differs?: boolean;
}
export const narrow = (list: readonly RefusedAddress[], by: Narrowing) =>
  list.filter((a) => (!by.app || a.refusals.some((r) => r.app === by.app)) && (!by.medium || a.medium === by.medium) && (!by.differs || a.differs.length > 0));

export function find(list: readonly RefusedAddress[], words: string): RefusedAddress[] {
  const wanted = words.trim().toLowerCase();
  // "082 000 7316" is +27820007316 here: the trunk zero is not part of the stored number.
  const digits = /^[+\d\s().-]+$/.test(wanted) ? wanted.replace(/\D/g, "").replace(/^0+/, "") : "";
  return list.filter((a) => (a.address.startsWith("+") ? digits.length >= 3 && a.address.includes(digits) : a.address.includes(wanted)));
}
