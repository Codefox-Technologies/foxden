import type { LushaContact } from "./types";

/**
 * Where a Lusha reveal's phones and emails came from, and whether the person is
 * ready to hand to a rep. Pure: the service records it, the MCP tools return it.
 *
 * Data Waterfall (on in the account) falls through to outside
 * providers when Lusha has no phone or email. Lusha marks each data point it
 * returns with `dataSource` ("lusha" or a provider id such as "wiza") once the
 * waterfall ran, and omits it when the waterfall did not run, so an absent
 * `dataSource` is Lusha's own data. The SDR's scoreboard counts the two apart.
 */
type LushaVia = "lusha" | "waterfall";

/** Which Lusha call revealed the person; `prospecting_enrich` does not report a per-point source. */
export type LushaEndpoint = "search_and_enrich" | "prospecting_enrich";

export interface LushaPointSource {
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
  // `dataSource` appears on a point only once the waterfall ran, even when Lusha itself answered.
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

/** One line for a timeline title: "Lusha", or "Lusha + waterfall (wiza)" when an outside provider delivered something. */
export function provenanceLabel(p: LushaProvenance): string {
  const outside = [...new Set(p.points.filter((x) => x.via === "waterfall").map((x) => x.provider))];
  return outside.length ? `Lusha + waterfall (${outside.join(", ")})` : "Lusha";
}

export type LushaReadiness =
  | { ready: true }
  | { ready: false; reason: "no_mobile" | "no_email" | "dnc_flagged" | "no_mobile_or_email" };

/**
 * What a prospect needs before it is ready to import: the workspace's
 * `prospect_ready_when` (INT-09). Mirrors the registry's list; this
 * file stays free of imports so the prospect page can read it in the browser.
 */
type ReadyWhen = "mobile" | "email" | "either" | "both";

/**
 * Whether a revealed person is ready to import under the workspace's rule. A
 * mobile counts when it is the one the mapper would write (the first mobile, as
 * `mapLushaToContactPatch` picks it) and is not flagged do-not-call; an email
 * when it is not a personal one. A direct line or a switchboard is no mobile.
 * `both` is Bastian's rule ("If there is no mobile number you can
 * find, it doesn't go into Fennec"), Codefox's row since migration 0212, and
 * says why in the order it always did: no mobile, a do-not-call one, no email.
 */
export function readinessOf(c: LushaContact, rule: ReadyWhen): LushaReadiness {
  const mobile = (c.phones ?? []).find((p) => p.number && ["mobile", "cell"].includes((p.type ?? "").toLowerCase()));
  const email = (c.emails ?? []).find((e) => e.email && (e.type ?? "work").toLowerCase() !== "personal");
  const noMobile = !mobile ? ("no_mobile" as const) : mobile.doNotCall ? ("dnc_flagged" as const) : null;
  const refused = (reason: Extract<LushaReadiness, { ready: false }>["reason"]) => ({ ready: false as const, reason });
  if (rule === "email") return email ? { ready: true } : refused("no_email");
  if (rule === "either") return !noMobile || email ? { ready: true } : refused(mobile ? "dnc_flagged" : "no_mobile_or_email");
  if (noMobile) return refused(noMobile);
  if (rule === "both" && !email) return refused("no_email");
  return { ready: true };
}

/**
 * The masked candidates worth a reveal, ticked when a search lands: a mobile or
 * a work email, whatever the import rule, so the ticks read as they always did
 * (Corwin). The reveal's `readinessOf` still decides what is imported.
 */
export const worthRevealing = (c: { hasMobilePhone?: boolean; hasWorkEmail?: boolean }) => Boolean(c.hasMobilePhone || c.hasWorkEmail);

/** What a reveal found, without the numbers or addresses: phone types, whether an email exists, and each point's source. */
export function foundSummary(c: LushaContact) {
  return {
    phones: (c.phones ?? []).filter((p) => p.number).map((p) => ({ type: p.type ?? "unknown", doNotCall: Boolean(p.doNotCall), via: viaOf(p.dataSource), provider: p.dataSource ?? "lusha" })),
    hasEmail: (c.emails ?? []).some((e) => e.email),
    hasWorkEmail: (c.emails ?? []).some((e) => e.email && (e.type ?? "").toLowerCase() === "work"),
  };
}
