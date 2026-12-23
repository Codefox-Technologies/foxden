import type { LushaContact } from "./types";

/**
 * Data Waterfall asks outside providers when Lusha has no phone or email. Once it ran, Lusha marks each
 * data point with `dataSource` ("lusha" or a provider id such as "wiza"); an absent `dataSource` is
 * Lusha's own data.
 */
type LushaVia = "lusha" | "waterfall";

/** `prospecting_enrich` runs with Data Waterfall off, so nothing in it is marked and all of it is Lusha's own. */
export type LushaEndpoint = "search_and_enrich" | "prospecting_enrich";

interface LushaPointSource {
  field: "email" | "phone";
  type?: string;
  via: LushaVia;
  provider: string;
  credits?: number;
  doNotCall?: boolean;
}

export interface LushaProvenance {
  endpoint: LushaEndpoint;
  /** False when the endpoint does not mark data points, so `via` is Lusha by default, not by report. */
  reported: boolean;
  at: string;
  creditsCharged: number;
  points: LushaPointSource[];
  waterfall?: { status?: string; statusReason?: string; missing?: { type?: string; status?: string }[] };
}

export function viaOf(dataSource?: string): LushaVia {
  return dataSource && dataSource.toLowerCase() !== "lusha" ? "waterfall" : "lusha";
}

export function provenanceOf(
  c: LushaContact,
  opts: { endpoint: LushaEndpoint; creditsCharged: number; status?: string; statusReason?: string; now?: Date },
): LushaProvenance {
  const point = (field: "email" | "phone", p: { type?: string; dataSource?: string; credits?: number; doNotCall?: boolean }) => ({
    field,
    ...(p.type ? { type: p.type } : {}),
    via: viaOf(p.dataSource),
    provider: p.dataSource ?? "lusha",
    ...(p.credits !== undefined ? { credits: p.credits } : {}),
    ...(field === "phone" ? { doNotCall: Boolean(p.doNotCall) } : {}),
  });
  const points: LushaPointSource[] = [
    ...(c.phones ?? []).filter((p) => p.number).map((p) => point("phone", p)),
    ...(c.emails ?? []).filter((e) => e.email).map((e) => point("email", e)),
  ];
  // `dataSource` appears only once the waterfall ran, even when Lusha itself answered.
  const marked = [...(c.phones ?? []), ...(c.emails ?? [])].some((p) => p.dataSource !== undefined);
  const ran = Boolean(opts.status || opts.statusReason || c.missingDataPoints?.length || marked);
  return {
    endpoint: opts.endpoint,
    reported: opts.endpoint === "search_and_enrich",
    at: (opts.now ?? new Date()).toISOString(),
    creditsCharged: opts.creditsCharged,
    points,
    ...(ran
      ? {
          waterfall: {
            ...(opts.status ? { status: opts.status } : {}),
            ...(opts.statusReason ? { statusReason: opts.statusReason } : {}),
            ...(c.missingDataPoints?.length ? { missing: c.missingDataPoints.map((m) => ({ type: m.type, status: m.status })) } : {}),
          },
        }
      : {}),
  };
}

/** "Lusha", or "Lusha + waterfall (wiza)" when an outside provider delivered something. */
export function provenanceLabel(p: LushaProvenance): string {
  const outside = [...new Set(p.points.filter((x) => x.via === "waterfall").map((x) => x.provider))];
  return outside.length ? `Lusha + waterfall (${outside.join(", ")})` : "Lusha";
}

export type LushaReadiness =
  | { ready: true }
  | { ready: false; reason: "no_mobile" | "no_email" | "dnc_flagged" | "no_mobile_or_email" };

/**
 * The workspace's `prospect_ready_when`. Must match the registry's list; no imports here, so the prospect
 * page can read it in the browser.
 */
type ReadyWhen = "mobile" | "email" | "either" | "both";

/**
 * A mobile counts when it is the one the mapper would write (the first) and is not flagged do-not-call; an
 * email when it is not a personal one. A direct line or a switchboard is no mobile. `both` says why in
 * this order: no mobile, a do-not-call one, no email.
 */
export function readinessOf(c: LushaContact, rule: ReadyWhen): LushaReadiness {
  const mobile = (c.phones ?? []).find((p) => p.number && ["mobile", "cell"].includes((p.type ?? "").toLowerCase()));
  // Lusha's v3 calls a personal address "private".
  const email = (c.emails ?? []).find((e) => e.email && !["personal", "private"].includes((e.type ?? "work").toLowerCase()));
  const noMobile = !mobile ? ("no_mobile" as const) : mobile.doNotCall ? ("dnc_flagged" as const) : null;
  const refused = (reason: Extract<LushaReadiness, { ready: false }>["reason"]) => ({ ready: false as const, reason });
  if (rule === "email") return email ? { ready: true } : refused("no_email");
  if (rule === "either") return !noMobile || email ? { ready: true } : refused(mobile ? "dnc_flagged" : "no_mobile_or_email");
  if (noMobile) return refused(noMobile);
  if (rule === "both" && !email) return refused("no_email");
  return { ready: true };
}

/**
 * Ticked when a search lands: a mobile or a work email, whatever the import rule. `readinessOf` still
 * decides what is imported.
 */
export const worthRevealing = (c: { hasMobilePhone?: boolean; hasWorkEmail?: boolean }) => Boolean(c.hasMobilePhone || c.hasWorkEmail);

/** Without the numbers or addresses: phone types, whether an email exists, and each point's source. */
export function foundSummary(c: LushaContact) {
  return {
    phones: (c.phones ?? []).filter((p) => p.number).map((p) => ({ type: p.type ?? "unknown", doNotCall: Boolean(p.doNotCall), via: viaOf(p.dataSource), provider: p.dataSource ?? "lusha" })),
    hasEmail: (c.emails ?? []).some((e) => e.email),
    hasWorkEmail: (c.emails ?? []).some((e) => e.email && (e.type ?? "").toLowerCase() === "work"),
  };
}
