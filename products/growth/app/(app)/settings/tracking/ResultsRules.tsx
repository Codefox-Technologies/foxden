import { eq } from "drizzle-orm";
import { setResultsRulesAction } from "@/components/results/revenue/actions";
import { ResultsRules } from "@/components/results/revenue/ResultsRulesForms";
import { TrackingAsk } from "@/components/results/revenue/TrackingAsk";
import { SettingsSection } from "@/components/settings/Section";
import { Alert } from "@/packages/brand/react/Notice";
import { ANALYTICS_FLAG_KEYS, ANALYTICS_FLAGS, analyticsAskFingerprint, analyticsAskWords, getAnalyticsSettings } from "@/lib/analytics/settings";
import { ANALYTICS_FLAG_WORDS, COUNTING_PAGES } from "@/lib/analytics/words";
import type { User } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { getRevenueSettings } from "@/lib/revenue/rules";
import { answerCountingAskAction, saveCountingAction } from "./counting-actions";
import { RuleSwitch } from "./TrackingForms";

export async function ResultsRulesSection({ user }: { user: User }) {
  const db = getDb();
  const [settings, counting] = await Promise.all([getRevenueSettings(db), getAnalyticsSettings(db)]);
  const [askedBy] = counting.askedBy ? await db.select({ name: users.name, kind: users.kind }).from(users).where(eq(users.id, counting.askedBy)).limit(1) : [];
  return (
    <>
      <SettingsSection id="counting" title={COUNTING_PAGES.title} description={COUNTING_PAGES.line}>
        <div className="growth-stack">
          {counting.asked && counting.askedAt ? (
            <TrackingAsk
              asks="change how your pages and the blog count"
              askedBy={askedBy ? { name: askedBy.name, agent: askedBy.kind === "agent" } : null}
              askedAt={counting.askedAt}
              changes={analyticsAskWords(counting)}
              note={counting.askNote}
              release={{ says: COUNTING_PAGES.confirm, release: { shape: "form", act: answerCountingAskAction.bind(null, true, analyticsAskFingerprint(counting)), fields: {} }, sendBack: { shape: "form", act: answerCountingAskAction.bind(null, false, ""), fields: {} }, reasonMax: 300, stays: "Counting stays as it is." }}
            />
          ) : null}
          {counting.sentBackNote && !counting.askedAt ? (
            <Alert tone="warning" title="A change was sent back">
              {counting.sentBackNote}
            </Alert>
          ) : null}
          {ANALYTICS_FLAG_KEYS.map((key) => (
            <RuleSwitch
              key={key}
              name={key}
              label={ANALYTICS_FLAG_WORDS[key].label}
              description={counting[ANALYTICS_FLAGS[key].column] ? ANALYTICS_FLAG_WORDS[key].on : ANALYTICS_FLAG_WORDS[key].off}
              checked={counting[ANALYTICS_FLAGS[key].column]}
              save={saveCountingAction}
              readOnly={false}
            />
          ))}
        </div>
      </SettingsSection>
      <SettingsSection id="credit" title="Credit for won deals" description="How won deals are credited to what led to them, and who sees revenue.">
        <ResultsRules lookback={settings.lookbackDays} model={settings.defaultModel} seenBy={settings.revenueSeenBy} save={setResultsRulesAction} />
      </SettingsSection>
    </>
  );
}
