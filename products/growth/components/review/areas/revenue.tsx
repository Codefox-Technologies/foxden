import type { ReactNode } from "react";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { canManage } from "@/lib/auth/require";
import type { WaitingItem } from "@/lib/outward/types";
import { cardDocument, cardLook } from "@/lib/revenue/card";
import { cardWords, getRevenueSettings, ruleChangeWords, RULES_SEND_BACK_MAX, rulesAskFingerprint, shownCardWords, type RevenueSettingsRow } from "@/lib/revenue/rules";
import { trackedSiteSays } from "@/lib/revenue/health";
import { getTrackedSite, SITE_LIMITS, siteAskRows } from "@/lib/revenue/sites";
import { companyBrand } from "@/lib/settings/workspace";
import { answerRulesAskAction, answerTrackedSiteAskAction } from "@/app/(app)/settings/tracking/actions";
import { answerCountingAskAction } from "@/app/(app)/settings/tracking/counting-actions";
import { analyticsAskFingerprint, COUNTING_ASK_ID, getAnalyticsSettings, type AnalyticsFlag } from "@/lib/analytics/settings";
import { ANALYTICS_FLAG_WORDS, COUNTING_PAGES } from "@/lib/analytics/words";
import { ReviewBody, ReviewParts } from "../ReviewBody";
import type { Call } from "../types";
import type { AreaReviews } from "./index";
import { RELEASE_SAYS } from "@/lib/outward/release-words";
import { ReadOnlyNote } from "@/packages/brand/react/Notice";
import { HOLD_WHO } from "@/lib/outward/words";

/** Release and Send back are for a manager, never an agent. */

const form = (act: (prev: never, form: FormData) => Promise<unknown>): Call => ({ shape: "form", act: act as unknown as Extract<Call, { shape: "form" }>["act"], fields: {} });

function Body({ item, rows, extra }: { item: WaitingItem; rows: Array<{ label: string; was: string; now: string }>; extra?: ReactNode }) {
  return <ReviewBody item={item} thing={<ReviewParts groups={[{ rows }]} />} extra={extra} />;
}

function ruleRow(rules: RevenueSettingsRow, key: string, value: unknown): { label: string; was: string; now: string } {
  const [label, ...rest] = ruleChangeWords(rules, key, value).split(": ");
  const now = rest.join(": ");
  if (/, then /.test(now)) {
    const [was, after] = now.split(", then ");
    return { label: label!, was: was!, now: after! };
  }
  const current = ruleChangeWords(rules, key, key.startsWith("words.") ? rules[key.slice(6) as keyof RevenueSettingsRow] : key === "privacy_url" ? rules.privacyUrl : rules[key === "join_from_email" ? "joinFromEmail" : key === "keep_click_ids" ? "keepClickIds" : key === "honour_gpc" ? "honourGpc" : "tagEmailLinks"]);
  return { label: label!, was: current.split(": ").slice(1).join(": "), now };
}

export const revenueReviews: AreaReviews = {
  async site_tracking(db, user, item) {
    const decide = user.kind !== "agent" && canManage(user);
    if (item.id === COUNTING_ASK_ID) {
      const counting = await getAnalyticsSettings(db);
      if (!counting.asked || !counting.askedAt) return null;
      const rows = Object.entries(counting.asked).map(([k, v]) => ({ label: ANALYTICS_FLAG_WORDS[k as AnalyticsFlag]?.label ?? k, was: v ? "Off" : "On", now: v ? "On" : "Off" }));
      return {
        body: <Body item={item} rows={rows} />,
        decision: decide
          ? {
              confirm: COUNTING_PAGES.confirm,
              blocked: null,
              release: form(answerCountingAskAction.bind(null, true, analyticsAskFingerprint(counting))),
              done: { words: COUNTING_PAGES.releasedDone },
              sendBack: form(answerCountingAskAction.bind(null, false, "")),
              sendBackDone: COUNTING_PAGES.sentBackDone,
              reason: true,
              reasonMax: 300,
            }
          : null,
        readOnly: null,
      };
    }
    if (item.id === "rules") {
      const rules = await getRevenueSettings(db);
      if (!rules.askedRules || !rules.askedAt) return null;
      const asked = rules.askedRules;
      const wordsChange = Object.keys(asked).some((k) => k.startsWith("words.") || k === "privacy_url" || k === "known_needs_yes" || k === "known_line");
      const brand = wordsChange ? await companyBrand() : null;
      const next = {
        ...rules,
        ...Object.fromEntries(Object.entries(asked).filter(([k]) => k.startsWith("words.")).map(([k, v]) => [k.slice(6), v])),
        privacyUrl: "privacy_url" in asked ? (asked.privacy_url as string | null) : rules.privacyUrl,
        knownNeedsYes: "known_needs_yes" in asked ? asked.known_needs_yes === true : rules.knownNeedsYes,
        knownLine: "known_line" in asked ? (asked.known_line as string | null) : rules.knownLine,
      };
      return {
        body: (
          <Body
            item={item}
            rows={Object.entries(asked).map(([k, v]) => ruleRow(rules, k, v))}
            extra={
              wordsChange ? (
                <PreviewFrame title="The remember question as visitors would read it" scale={0.7} height={230} eager html={cardDocument(shownCardWords(next), "remember", cardLook(brand?.accent ?? null, brand?.logoUrl ?? null), next.privacyUrl)} />
              ) : null
            }
          />
        ),
        decision: decide
          ? {
              confirm: RELEASE_SAYS.trackingRules,
              blocked: null,
              release: form(answerRulesAskAction.bind(null, true, rulesAskFingerprint(rules))),
              done: { words: "Released. The rules are changed." },
              sendBack: form(answerRulesAskAction.bind(null, false, "")),
              sendBackDone: "Sent back. The rules stay as they are.",
              reason: true,
              reasonMax: RULES_SEND_BACK_MAX,
            }
          : null,
        readOnly: decide ? null : <ReadOnlyNote title={HOLD_WHO.managers}>The rules stay as they are until then.</ReadOnlyNote>,
      };
    }
    const view = await getTrackedSite(db, item.id);
    if (!view || !view.site.askedAt || view.site.archivedAt) return null;
    const { site } = view;
    // Every field the ask's fingerprint reads, from the one source the site's own page draws too.
    const rows = siteAskRows(site);
    const rememberAsked = site.askedMode === "remember" && site.mode !== "remember";
    return {
      body: (
        <Body
          item={item}
          rows={rows}
          extra={rememberAsked ? <p className="growth-muted">Visitors will be asked: {cardWords(await getRevenueSettings(db)).rememberTitle}</p> : null}
        />
      ),
      decision: decide
        ? {
            confirm: await trackedSiteSays(db, site),
            blocked: null,
            release: form(answerTrackedSiteAskAction.bind(null, site.id, true, view.fingerprint ?? "")),
            done: { words: `Released. ${site.name} changed.` },
            sendBack: form(answerTrackedSiteAskAction.bind(null, site.id, false, "")),
            sendBackDone: "Sent back. The site stays as it is.",
            reason: true,
            reasonMax: SITE_LIMITS.reason,
          }
        : null,
      readOnly: decide ? null : <ReadOnlyNote title={HOLD_WHO.managers}>Nothing changes for the site's visitors until then.</ReadOnlyNote>,
    };
  },
};
