import { OWN_IMAGE } from "@/lib/design/document";
import type { Refused } from "@/lib/access/manage";
import { POPUP_LIMITS, SITE_POPUP_REFUSE, SITE_REFUSE } from "./words";

/** Client-safe: the editor and preview read it as the server saves it. */

export const POPUP_OPENS = ["delay", "scroll", "exit", "button"] as const;
export const POPUP_WHERE = ["all", "only", "except"] as const;
export const POPUP_DEVICES = ["all", "wide"] as const;
export const POPUP_REMEMBER = ["visit", "days"] as const;

export type PopupOpens = (typeof POPUP_OPENS)[number];

export interface SitePopup {
  piece: { kind: "form" | "guide"; id: string } | null;
  heading: string;
  line: string;
  image: string;
  opens: PopupOpens;
  /** For `delay`: seconds on a page. */
  seconds: number;
  /** For `scroll`: per cent of the page scrolled. */
  percent: number;
  where: (typeof POPUP_WHERE)[number];
  /** For `only` and `except`: paths as they start, such as /blog. */
  paths: string[];
  devices: (typeof POPUP_DEVICES)[number];
  remember: (typeof POPUP_REMEMBER)[number];
  /** For `days`: how long a closed or answered pop-up stays away. */
  days: number;
  /** Off by default: a closed pop-up is remembered for its days, and a banner's no still deletes it. */
  rememberAfterYes: boolean;
}

export const POPUP_DEFAULTS: SitePopup = {
  piece: null,
  heading: "",
  line: "",
  image: "",
  opens: "delay",
  seconds: 20,
  percent: 50,
  where: "all",
  paths: [],
  devices: "all",
  remember: "days",
  days: 30,
  rememberAfterYes: false,
};

const pick = <T extends string>(list: readonly T[], v: unknown, fallback: T): T => ((list as readonly unknown[]).includes(v) ? (v as T) : fallback);
const whole = (v: unknown, min: number, max: number, fallback: number): number => (Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : fallback);

export function popupOf(raw: unknown): SitePopup {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const p = r.piece as { kind?: unknown; id?: unknown } | null | undefined;
  return {
    piece: p && (p.kind === "form" || p.kind === "guide") && typeof p.id === "string" && p.id ? { kind: p.kind, id: p.id } : null,
    heading: typeof r.heading === "string" ? r.heading : "",
    line: typeof r.line === "string" ? r.line : "",
    image: typeof r.image === "string" && OWN_IMAGE.test(r.image) ? r.image : "",
    opens: pick(POPUP_OPENS, r.opens, POPUP_DEFAULTS.opens),
    seconds: whole(r.seconds, POPUP_LIMITS.seconds[0], POPUP_LIMITS.seconds[1], POPUP_DEFAULTS.seconds),
    percent: whole(r.percent, POPUP_LIMITS.percent[0], POPUP_LIMITS.percent[1], POPUP_DEFAULTS.percent),
    where: pick(POPUP_WHERE, r.where, POPUP_DEFAULTS.where),
    paths: Array.isArray(r.paths) ? r.paths.filter((x): x is string => typeof x === "string") : [],
    devices: pick(POPUP_DEVICES, r.devices, POPUP_DEFAULTS.devices),
    remember: pick(POPUP_REMEMBER, r.remember, POPUP_DEFAULTS.remember),
    days: whole(r.days, POPUP_LIMITS.days[0], POPUP_LIMITS.days[1], POPUP_DEFAULTS.days),
    rememberAfterYes: r.rememberAfterYes === true,
  };
}

/**
 * A change to the pop-up: only what is given changes. One of `form_id` and `guide_id` names what it offers (empty
 * clears it).
 */
export interface PopupInput {
  /** The pop-up as a site keeps it names what it offers so (a held change carries it): `{ kind, id }` or null. */
  piece?: unknown;
  form_id?: unknown;
  guide_id?: unknown;
  heading?: unknown;
  line?: unknown;
  image?: unknown;
  opens?: unknown;
  seconds?: unknown;
  percent?: unknown;
  where?: unknown;
  paths?: unknown;
  devices?: unknown;
  remember?: unknown;
  days?: unknown;
  remember_after_yes?: unknown;
}

const oneLine = (raw: unknown): string => (typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "");
const refused = (v: unknown): v is Refused => typeof v === "object" && v !== null && "error" in v;

function number(raw: unknown): number | null {
  const n = typeof raw === "string" && raw.trim() ? Number(raw) : raw;
  return typeof n === "number" && Number.isInteger(n) ? n : null;
}

/** A path as a visitor's address starts: `/` and what follows, no spaces, no address of a site. */
function readPath(raw: unknown): string | Refused {
  const path = oneLine(raw);
  if (!/^\/[^\s?#]*$/.test(path) || path.length > POPUP_LIMITS.path) return { error: SITE_POPUP_REFUSE.path };
  return path;
}

export function readPopup(raw: unknown, current: SitePopup): SitePopup | Refused {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: SITE_POPUP_REFUSE.shape };
  const input = raw as PopupInput;
  const out: SitePopup = { ...current, paths: [...current.paths] };
  const formId = input.form_id === undefined || input.form_id === null ? undefined : oneLine(input.form_id);
  const guideId = input.guide_id === undefined || input.guide_id === null ? undefined : oneLine(input.guide_id);
  if (formId && guideId) return { error: SITE_POPUP_REFUSE.onePiece };
  if (input.piece !== undefined) out.piece = popupOf({ piece: input.piece }).piece;
  if (formId) out.piece = { kind: "form", id: formId };
  else if (guideId) out.piece = { kind: "guide", id: guideId };
  else if (formId === "" || guideId === "") out.piece = null;
  if (input.heading !== undefined) {
    const heading = oneLine(input.heading);
    if (heading.length > POPUP_LIMITS.heading) return { error: SITE_POPUP_REFUSE.heading };
    out.heading = heading;
  }
  if (input.line !== undefined) {
    const line = oneLine(input.line);
    if (line.length > POPUP_LIMITS.line) return { error: SITE_POPUP_REFUSE.line };
    out.line = line;
  }
  if (input.image !== undefined) {
    const image = oneLine(input.image);
    if (image && !OWN_IMAGE.test(image)) return { error: SITE_POPUP_REFUSE.image };
    out.image = image;
  }
  if (input.opens !== undefined) {
    if (!(POPUP_OPENS as readonly unknown[]).includes(input.opens)) return { error: SITE_POPUP_REFUSE.opens };
    out.opens = input.opens as PopupOpens;
  }
  if (input.seconds !== undefined) {
    const s = number(input.seconds);
    if (s === null || s < POPUP_LIMITS.seconds[0] || s > POPUP_LIMITS.seconds[1]) return { error: SITE_POPUP_REFUSE.seconds };
    out.seconds = s;
  }
  if (input.percent !== undefined) {
    const p = number(input.percent);
    if (p === null || p < POPUP_LIMITS.percent[0] || p > POPUP_LIMITS.percent[1]) return { error: SITE_POPUP_REFUSE.percent };
    out.percent = p;
  }
  if (input.where !== undefined) {
    if (!(POPUP_WHERE as readonly unknown[]).includes(input.where)) return { error: SITE_POPUP_REFUSE.where };
    out.where = input.where as SitePopup["where"];
  }
  if (input.paths !== undefined) {
    const list = Array.isArray(input.paths) ? input.paths : typeof input.paths === "string" ? input.paths.split(/[\s,]+/) : null;
    if (!list) return { error: SITE_POPUP_REFUSE.path };
    const paths: string[] = [];
    for (const item of list) {
      if (typeof item === "string" && !item.trim()) continue;
      const path = readPath(item);
      if (refused(path)) return path;
      if (!paths.includes(path)) paths.push(path);
    }
    if (paths.length > POPUP_LIMITS.paths) return { error: SITE_POPUP_REFUSE.tooManyPaths };
    out.paths = paths;
  }
  if (out.where === "only" && out.paths.length === 0) return { error: SITE_POPUP_REFUSE.noPaths };
  if (input.devices !== undefined) {
    if (!(POPUP_DEVICES as readonly unknown[]).includes(input.devices)) return { error: SITE_POPUP_REFUSE.devices };
    out.devices = input.devices as SitePopup["devices"];
  }
  if (input.remember !== undefined) {
    if (!(POPUP_REMEMBER as readonly unknown[]).includes(input.remember)) return { error: SITE_POPUP_REFUSE.remember };
    out.remember = input.remember as SitePopup["remember"];
  }
  if (input.days !== undefined) {
    const d = number(input.days);
    if (d === null || d < POPUP_LIMITS.days[0] || d > POPUP_LIMITS.days[1]) return { error: SITE_POPUP_REFUSE.days };
    out.days = d;
  }
  if (input.remember_after_yes !== undefined) {
    if (typeof input.remember_after_yes !== "boolean") return { error: SITE_POPUP_REFUSE.rememberAfterYes };
    out.rememberAfterYes = input.remember_after_yes;
  }
  return out;
}

export const popupPieceListed = (popup: SitePopup, site: { formIds: readonly string[]; guideIds: readonly string[] }): boolean =>
  popup.piece !== null && (popup.piece.kind === "form" ? site.formIds : site.guideIds).includes(popup.piece.id);

/** Null when it may be on. */
export function popupProblem(popup: SitePopup, site: { formIds: readonly string[]; guideIds: readonly string[]; privacyUrl: string; needsPrivacyNotice?: boolean }): Refused | null {
  if (!popup.piece) return { error: SITE_POPUP_REFUSE.choosePiece };
  if (!popupPieceListed(popup, site)) return { error: SITE_POPUP_REFUSE.pieceNotShown };
  if (!popup.heading) return { error: SITE_POPUP_REFUSE.needsHeading };
  if (site.needsPrivacyNotice && !site.privacyUrl) return { error: SITE_REFUSE.privacyFirst };
  return null;
}

export function opensWords(p: Pick<SitePopup, "opens" | "seconds" | "percent">): string {
  switch (p.opens) {
    case "delay":
      return `after ${p.seconds} seconds on a page`;
    case "scroll":
      return `after ${p.percent} per cent of a page is scrolled`;
    case "exit":
      return "when the pointer leaves the window, on wide screens";
    case "button":
      return "only from a button";
  }
}

export function popupSummary(popup: SitePopup, names: ReadonlyMap<string, string>): string {
  const what = popup.piece ? (names.get(popup.piece.id) ?? "one no longer live") : "nothing yet";
  const where = popup.where === "all" ? "every page" : popup.where === "only" ? `pages starting ${popup.paths.join(", ")}` : `every page but ${popup.paths.join(", ")}`;
  return `"${popup.heading || "No heading yet"}", offering ${what}, ${opensWords(popup)}, on ${where}${popup.devices === "wide" ? ", wide screens only" : ""}`;
}

/**
 * `tracked`: Site tracking counts on one of the site's addresses, so the same line may set cookies and the sentence
 * must not say it sets none.
 */
export function privacySentence(opts: { company: string; siteHost: string; scriptHost: string; days: number | null; afterYes?: boolean; tracked?: boolean }): string {
  const company = opts.company || "our company";
  const kept = !opts.days
    ? `It keeps a note in your browser for the visit that you closed or answered the pop-up`
    : opts.afterYes
      ? `It keeps a note in your browser for the visit that you closed or answered the pop-up, and, if you agreed to preference storage, for up to ${opts.days} days`
      : `It keeps a note in your browser for up to ${opts.days} days that you closed or answered the pop-up, and deletes it if you say no to preference storage`;
  const what = opts.tracked
    ? `draws our sign-up forms and one pop-up, and counts visits to the site, as the part of this notice about visits explains, with the cookies it sets for them`
    : `draws our sign-up forms and one pop-up. It sets no cookies`;
  return `On ${opts.siteHost} a script from ${opts.scriptHost}, run by ${company}, ${what}. ${kept}. When you sign up, what you enter goes to ${company}, as our privacy notice explains.`;
}

export interface SitePopupConfig {
  kind: "form" | "guide";
  key: string;
  heading: string;
  line: string;
  image: string;
  imageSize: [number, number] | null;
  opens: SitePopup["opens"];
  seconds: number;
  percent: number;
  where: SitePopup["where"];
  paths: string[];
  devices: SitePopup["devices"];
  /** Days a closed or answered pop-up stays away; 0 for the visit only. */
  days: number;
  afterYes: boolean;
}

export function popupConfig(popup: SitePopup, kind: "form" | "guide", key: string, imageSize: [number, number] | null): SitePopupConfig {
  return {
    kind,
    key,
    heading: popup.heading,
    line: popup.line,
    image: popup.image,
    imageSize: popup.image ? imageSize : null,
    opens: popup.opens,
    seconds: popup.seconds,
    percent: popup.percent,
    where: popup.where,
    paths: popup.where === "all" ? [] : popup.paths,
    devices: popup.devices,
    days: popup.remember === "days" ? popup.days : 0,
    afterYes: popup.remember === "days" && popup.rememberAfterYes,
  };
}
