import { DEFAULT_RULE } from "./default";
import { regionRuleSchema, type RegionRule } from "./schema";

/**
 * Each is off until a manager switches it on, and then it is the company's own rule. A preset is never applied for a
 * company, and nothing here says one is enough for any law. Two carry words with the company's name, filled in when
 * switched on.
 */

export const PRESET_REGIONS = ["GB", "DE", "FR", "EU", "US", "CA", "ZA", "AU"] as const;
export type PresetRegion = (typeof PRESET_REGIONS)[number];

export const isPresetRegion = (region: string): region is PresetRegion => (PRESET_REGIONS as readonly string[]).includes(region);

/** The day the sources were read. */
const READ = "2026-12-04";

const cite = (label: string, url: string) => ({ label, url, read: READ });

const PECR = "https://www.legislation.gov.uk/uksi/2003/2426/regulation";
const UK_GDPR = "https://www.legislation.gov.uk/eur/2016/679/article";

const SOURCES: Readonly<Record<PresetRegion, RegionRule["citations"]>> = {
  GB: [
    cite("PECR regulation 22, unsolicited email [U1]", `${PECR}/22`),
    cite("PECR regulation 23, identity and an address to stop [U2]", `${PECR}/23`),
    cite("PECR regulation 6, a picture or a link that reads a device", `${PECR}/6`),
    cite("ICO, business-to-business marketing [U5]", "https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/business-to-business-marketing/"),
    cite(
      "ICO, electronic mail marketing [U6]",
      "https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/guide-to-pecr/electronic-and-telephone-marketing/electronic-mail-marketing/",
    ),
    cite("UK GDPR Article 6, lawful basis, with 6(11) from the Data (Use and Access) Act 2025 section 70 [U8]", `${UK_GDPR}/6`),
    cite("UK GDPR Article 14, telling a person where their details came from [U12]", `${UK_GDPR}/14`),
    cite("UK GDPR Article 21, the right to object to direct marketing [U13]", `${UK_GDPR}/21`),
  ],
  DE: [cite("UWG section 7(2) number 2 and 7(3), unsolicited advertising by email [E3]", "https://www.gesetze-im-internet.de/uwg_2004/__7.html")],
  FR: [
    cite("CNIL, commercial prospecting by email [E4]", "https://www.cnil.fr/fr/la-prospection-commerciale-par-courrier-electronique-sms-mms-et-automate-dappel"),
    cite("GDPR Article 14, telling a person where their details came from [E2]", `${UK_GDPR}/14`),
    cite("GDPR Article 21, the right to object to direct marketing [E2]", `${UK_GDPR}/21`),
  ],
  EU: [cite("ePrivacy Directive Article 13(3) and (5), unsolicited communications [E1]", "https://www.legislation.gov.uk/eudr/2002/58/article/13")],
  US: [
    cite("FTC, CAN-SPAM Act: a compliance guide for business [A1]", "https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business"),
    cite("15 U.S.C. 7704(a)(1) to (5), what every commercial email carries [A2]", "https://www.law.cornell.edu/uscode/text/15/7704"),
  ],
  CA: [
    cite("CASL sections 1(3), 6(1), 6(2), 10(9)(b) and 11 [C1]", "https://laws-lois.justice.gc.ca/eng/acts/E-1.6/FullText.html"),
    cite("Electronic Commerce Protection Regulations, SOR/2012-36 [C3]", "https://laws-lois.justice.gc.ca/eng/regulations/SOR-2012-36/FullText.html"),
  ],
  ZA: [
    cite("POPIA section 69, direct marketing by unsolicited electronic communications [Z1]", "https://www.gov.za/documents/protection-personal-information-act"),
    cite("Information Regulator, Guidance Note on Direct Marketing [Z2]", "https://inforegulator.org.za/guidance-notes/"),
  ],
  AU: [cite("Spam Act 2003 sections 16, 17 and 18, and Schedule 2 clause 4 [AU1]", "https://www.legislation.gov.au/C2004A01214/latest/text")],
};

const carry = (more: Partial<RegionRule["must_carry"]>): RegionRule["must_carry"] => ({ ...DEFAULT_RULE.must_carry, ...more });

export const PRESET_LINES: Readonly<Record<PresetRegion, string>> = {
  GB: "United Kingdom: cold email to companies Companies House or a person vouches for, with where you found them and how to object; personal addresses and sole traders only with their agreement; no tracking.",
  DE: "Germany: no cold messages; only customers, people who asked and people who agreed. No tracking.",
  FR: "France: cold email to a person at a company only about their job, role addresses allowed, personal addresses only with agreement; where you found them and how to object; no tracking.",
  EU: "Other EU members: no cold messages; only customers, people who asked and people who agreed. No tracking.",
  US: "United States: cold email allowed, with your postal address and a line saying it is a sales message.",
  CA: "Canada: cold email only to an address its owner published, about their job, with your postal address and how to reach you.",
  ZA: "South Africa: one message asking whether they agree to hear from you, and nothing more unless they say yes.",
  AU: "Australia: cold email only to an address its owner published, about their work, with how to reach you.",
};

export function presetRule(region: PresetRegion, company: string): RegionRule {
  const base = { citations: SOURCES[region], words: PRESET_LINES[region] };
  const rule = (() => {
    switch (region) {
      case "GB":
        return {
          region,
          electronic: { cold_named: "opt_out", cold_role: "opt_out", cold_individual: "consent", unknown_subscriber: "as_individual", customer: "allowed", enquired_months: null },
          tracking: "never",
          must_carry: carry({ source_line: true, objection_line: true, privacy_link: true }),
          opt_out_days: 0,
        };
      case "DE":
      case "EU":
        return {
          region,
          electronic: { cold_named: "consent", cold_role: "consent", cold_individual: "consent", unknown_subscriber: "as_corporate", customer: "allowed", enquired_months: null },
          tracking: "never",
          must_carry: carry({}),
          opt_out_days: 0,
        };
      case "FR":
        return {
          region,
          electronic: { cold_named: "role_relevant", cold_role: "opt_out", cold_individual: "consent", unknown_subscriber: "as_corporate", customer: "allowed", enquired_months: null },
          tracking: "never",
          must_carry: carry({ source_line: true, objection_line: true, privacy_link: true }),
          opt_out_days: 0,
        };
      case "US":
        return {
          region,
          electronic: { cold_named: "opt_out", cold_role: "opt_out", cold_individual: "opt_out", unknown_subscriber: "as_corporate", customer: "allowed", enquired_months: null },
          tracking: "allowed",
          must_carry: carry({ postal_address: true, ad_notice: `This is a sales message from ${company.replace(/\.+$/, "")}.` }),
          opt_out_days: 10,
        };
      case "CA":
        return {
          region,
          electronic: { cold_named: "published_relevant", cold_role: "published_relevant", cold_individual: "published_relevant", unknown_subscriber: "as_corporate", customer: "allowed", enquired_months: 6 },
          tracking: "allowed",
          must_carry: carry({ postal_address: true, contact_details: true }),
          opt_out_days: 10,
        };
      case "ZA":
        return {
          region,
          electronic: { cold_named: "ask_once", cold_role: "ask_once", cold_individual: "ask_once", unknown_subscriber: "as_corporate", customer: "allowed", enquired_months: null },
          tracking: "allowed",
          must_carry: carry({
            consent_ask: `May ${company} send you an occasional email about its products and services? You can say no here, and if you say yes you can tell us to stop at any time.`,
          }),
          opt_out_days: 0,
        };
      case "AU":
        return {
          region,
          electronic: { cold_named: "published_relevant", cold_role: "published_relevant", cold_individual: "published_relevant", unknown_subscriber: "as_corporate", customer: "allowed", enquired_months: null },
          tracking: "allowed",
          must_carry: carry({ contact_details: true }),
          opt_out_days: 5,
        };
    }
  })();
  return regionRuleSchema.parse({ ...rule, ...base });
}

export const presetList = (company: string): RegionRule[] => PRESET_REGIONS.map((r) => presetRule(r, company));
