import { z } from "zod";

/**
 * Matched in the visitor's browser (`./survey-module.ts` holds the same matching in its own text), so the server
 * never learns which page a visitor reads. Pure and client-safe.
 */

export const OPENS = ["delay", "scroll", "exit", "click", "code"] as const;
export const PAGE_MODES = ["every", "only", "except"] as const;
export const PATH_OPS = ["is", "starts", "contains"] as const;
export const PARAM_OPS = ["set", "is", "contains"] as const;
export const CAME_FROM = ["any", "includes", "excludes", "none"] as const;
export const DEVICES = ["all", "wide", "phone"] as const;

export const RULE_LIMITS = { seconds: 300, pathRules: 50, path: 200, params: 5, paramName: 40, paramValue: 100, hosts: 10, host: 100, selector: 200, visitPages: 50, visitSeconds: 3600 } as const;

/** A full address cut to its path, no query or `#`, case and a trailing slash ignored. */
export function cleanPath(raw: string): string {
  let p = raw.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p)) {
    try {
      p = new URL(p).pathname;
    } catch {
    }
  }
  p = p.replace(/[?#].*$/, "").toLowerCase();
  if (p.length > 1) p = p.replace(/\/+$/, "");
  return p;
}

const pathRule = z.object({
  op: z.enum(PATH_OPS),
  path: z
    .string()
    .transform((s) => cleanPath(s))
    .refine((s) => s.length >= 1 && s.length <= RULE_LIMITS.path, { message: `Each page rule is a path of 1 to ${RULE_LIMITS.path} characters, such as /products/.` }),
});

const param = z.object({
  name: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_.-]{1,40}$/, { message: "An address parameter's name is letters, digits, _ . or -, at most 40 (such as ref or utm_source)." }),
  op: z.enum(PARAM_OPS),
  value: z.string().trim().max(RULE_LIMITS.paramValue).default(""),
});

const host = z
  .string()
  .trim()
  .toLowerCase()
  .transform((h) => h.replace(/^[a-z]+:\/\//, "").replace(/\/.*$/, ""))
  .refine((h) => h.length >= 1 && h.length <= RULE_LIMITS.host, { message: "Each site a visitor came from is part of its address, such as google or linkedin.com." });

export const siteSurveyRules = z
  .object({
    opens: z
      .object({
        kind: z.enum(OPENS).default("delay"),
        seconds: z.number().int().min(0).max(RULE_LIMITS.seconds).default(10),
        percent: z.number().int().min(10).max(100).default(50),
        selector: z.string().trim().max(RULE_LIMITS.selector).default(""),
      })
      .default({ kind: "delay", seconds: 10, percent: 50, selector: "" }),
    pages: z
      .object({ mode: z.enum(PAGE_MODES).default("every"), rules: z.array(pathRule).max(RULE_LIMITS.pathRules).default([]) })
      .default({ mode: "every", rules: [] }),
    params: z.array(param).max(RULE_LIMITS.params).default([]),
    cameFrom: z
      .object({ mode: z.enum(CAME_FROM).default("any"), hosts: z.array(host).max(RULE_LIMITS.hosts).default([]) })
      .default({ mode: "any", hosts: [] }),
    devices: z.enum(DEVICES).default("all"),
    visit: z
      .object({ pages: z.number().int().min(1).max(RULE_LIMITS.visitPages).nullable().default(null), seconds: z.number().int().min(1).max(RULE_LIMITS.visitSeconds).nullable().default(null) })
      .default({ pages: null, seconds: null }),
  })
  .strict()
  .superRefine((r, ctx) => {
    if (r.opens.kind === "click" && !r.opens.selector) ctx.addIssue({ code: "custom", message: "Say which element opens it on a click: a CSS selector such as #help or .ask-us.", path: ["opens", "selector"] });
    if (r.pages.mode !== "every" && r.pages.rules.length === 0) ctx.addIssue({ code: "custom", message: "Give at least one page rule, or show it on every page.", path: ["pages", "rules"] });
    if ((r.cameFrom.mode === "includes" || r.cameFrom.mode === "excludes") && r.cameFrom.hosts.length === 0) ctx.addIssue({ code: "custom", message: "Name at least one site a visitor came from, or show it whatever they came from.", path: ["cameFrom", "hosts"] });
    for (const p of r.params) if (p.op !== "set" && !p.value) ctx.addIssue({ code: "custom", message: `Give the value ${p.name} should have, or say it only needs to be set.`, path: ["params"] });
  });

export type SiteSurveyRules = z.infer<typeof siteSurveyRules>;

export const DEFAULT_RULES: SiteSurveyRules = siteSurveyRules.parse({});

export function readRules(raw: unknown): { rules: SiteSurveyRules } | { error: string } {
  const parsed = siteSurveyRules.safeParse(raw ?? {});
  if (parsed.success) return { rules: parsed.data };
  const issue = parsed.error.issues[0]!;
  const unknownKey = issue.code === "unrecognized_keys" ? `rules take opens, pages, params, cameFrom, devices and visit only.` : null;
  return { error: unknownKey ?? (issue.message && !/^(Invalid|Expected|Too)/.test(issue.message) ? issue.message : `The rule at ${issue.path.join(".") || "rules"} does not read: ${issue.message}`) };
}

/** An old or hand-made row falls back to the defaults it lacks. */
export function rulesOf(stored: unknown): SiteSurveyRules {
  const read = readRules(stored);
  return "rules" in read ? read.rules : DEFAULT_RULES;
}

export function pathMatches(rule: { op: (typeof PATH_OPS)[number]; path: string }, path: string): boolean {
  const p = cleanPath(path);
  if (rule.op === "is") return p === rule.path;
  if (rule.op === "starts") return p.startsWith(rule.path);
  return p.includes(rule.path);
}
