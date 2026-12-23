import { RULE_WORDS } from "../words";
import { regionRuleSchema, type RegionRule } from "./schema";

/** Migration 0321 inserts exactly this as `rgr_everywhere_1`, so the two must match. */
export const DEFAULT_RULE_VERSION_ID = "rgr_everywhere_1";

export const DEFAULT_RULE: RegionRule = regionRuleSchema.parse({
  region: "*",
  electronic: {
    cold_named: "opt_out",
    cold_role: "opt_out",
    cold_individual: "opt_out",
    unknown_subscriber: "as_corporate",
    customer: "allowed",
    enquired_months: null,
  },
  tracking: "allowed",
  must_carry: {
    identity: true,
    stop_link: true,
    postal_address: false,
    contact_details: false,
    ad_notice: null,
    source_line: false,
    objection_line: false,
    privacy_link: false,
    consent_ask: null,
  },
  opt_out_days: 0,
  words: RULE_WORDS.everywhere,
  citations: [],
});
