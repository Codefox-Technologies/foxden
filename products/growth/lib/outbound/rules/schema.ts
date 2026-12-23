import { z } from "zod/v3";

/**
 * Kept as data, a new version on every change. `*` covers every region without a rule of its own; `EU` a member state
 * without one. Identity and the stop line are on every rule and can never be taken off.
 */

/**
 * `opt_out`: allowed, with the way out in every message; `role_relevant`: only about their job; `published_relevant`:
 * only with where the address was published, and about their job; `ask_once`: one message asking whether they agree,
 * nothing else unless they say yes; `consent`: no cold message.
 */
export const RULE_KINDS = ["opt_out", "role_relevant", "published_relevant", "ask_once", "consent", "never"] as const;
export type RuleKind = (typeof RULE_KINDS)[number];

/** A country's two letters, `EU`, or `*`. */
export const RULE_REGION = /^([A-Z]{2}|EU|\*)$/;

const kind = z.enum(RULE_KINDS);
const short = (max: number) => z.string().trim().min(1).max(max);

export const ruleCitationSchema = z
  .object({
    label: short(200),
    url: z
      .string()
      .url()
      .max(2000)
      .refine((u) => /^https:\/\//i.test(u), "A source's address starts https://."),
    /** YYYY-MM-DD. */
    read: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
  .strict();

export const regionRuleSchema = z
  .object({
    region: z.string().regex(RULE_REGION),
    /** Email, LinkedIn notes and messages, WhatsApp (which also needs its own agreement). */
    electronic: z
      .object({
        cold_named: kind,
        cold_role: kind,
        /** Sole traders, partnerships and personal addresses. */
        cold_individual: kind,
        unknown_subscriber: z.enum(["as_individual", "as_corporate"]),
        customer: z.enum(["allowed", "not_allowed"]),
        /** Null: no limit. */
        enquired_months: z.number().int().min(1).max(120).nullable(),
      })
      .strict(),
    /** `never`: no open picture and no rewritten links, whatever the sequence says. */
    tracking: z.enum(["allowed", "never"]),
    must_carry: z
      .object({
        identity: z.literal(true),
        stop_link: z.literal(true),
        postal_address: z.boolean(),
        /** Besides the reply address. */
        contact_details: z.boolean(),
        ad_notice: short(300).nullable(),
        /** In the first message. */
        source_line: z.boolean(),
        /** In the first message, set apart. */
        objection_line: z.boolean(),
        privacy_link: z.boolean(),
        /** The words of the one message allowed. */
        consent_ask: short(1000).nullable(),
      })
      .strict(),
    /** Shown with a preset's sources; Growth stops at once whatever this says. */
    opt_out_days: z.number().int().min(0).max(60),
    words: short(500),
    /** Empty for a rule a company wrote. */
    citations: z.array(ruleCitationSchema).max(30),
  })
  .strict();

export type RegionRule = z.infer<typeof regionRuleSchema>;
export type MustCarry = RegionRule["must_carry"];
