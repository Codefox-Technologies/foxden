import { ne } from "drizzle-orm";
import { Facts } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/components/settings/Section";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert } from "@/packages/brand/react/Notice";
import { DecideDialog } from "@/components/paid/AudienceActions";
import { ReleaseCard } from "@/components/review/ReleaseCard";
import { ServiceName } from "@/components/settings/ServiceName";
import { MoreAbout } from "@/components/shell/MoreAbout";
import { companyName } from "@/lib/company/name";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { adAccounts } from "@/lib/db/schema";
import { RELEASE_SAYS } from "@/lib/outward/release-words";
import { ADS_RULES, getAdsSettings, NAMED_OF, QUESTION_SEND_BACK_MAX } from "@/lib/paid/permission";
import { LIMITS, PLATFORM_ORDER } from "@/lib/paid/platforms/limits";
import { defaultQuestion, NAMED_WORDS } from "@/lib/paid/question";
import { ADS_COPY, ADS_SETTING_WORDS, RULE_WORDS } from "@/lib/paid/words";
import { releaseQuestionAction, saveAdsSettingsAction, saveAdsSwitchAction, sendBackQuestionAction } from "./ads-actions";
import { AdsSwitch, QuestionForm, RulesForm } from "./AdsForms";
import "@/components/paid/paid.css";

const MARK_OF: Readonly<Record<keyof typeof NAMED_WORDS, string>> = { google_ads: "google", meta_ads: "meta", linkedin_ads: "linkedin", microsoft_ads: "microsoft" };

/** The default is everyone who has not said no; the switches under the rule narrow it. */
export async function AdsConsent({ user }: { user: User }) {
  const db = getDb();
  const manager = canManage(user) && user.kind !== "agent";
  const s = await getAdsSettings(db);
  const defaultQuestionWords = defaultQuestion(await companyName(db));
  const connected = [...new Set((await db.select({ platform: adAccounts.platform }).from(adAccounts).where(ne(adAccounts.state, "removed"))).map((a) => a.platform))].sort(
    (a, b) => PLATFORM_ORDER.indexOf(a) - PLATFORM_ORDER.indexOf(b),
  );
  // A platform the words do not name matters only while a yes covers just the platforms it named.
  const unnamed = s.yesNamesOnly ? connected.filter((p) => !s.question.named.includes(NAMED_OF[p])) : [];
  const words = (xs: readonly string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
  return (
    <>
      <SettingsSection id="ads" title="Who may be sent to ad platforms" description={ADS_COPY.ruleLine}>
        <div className="growth-stack">
          {manager ? null : (
            <Facts
              columns={2}
              items={[
                { label: "In an audience", value: RULE_WORDS[s.audienceRule].label },
                { label: "As a conversion", value: RULE_WORDS[s.conversionRule].label },
              ]}
            />
          )}
          <p className="growth-muted">{ADS_COPY.microsoftLine}</p>
          {s.ruleReason ? (
            <p className="growth-muted">
              Set by {s.ruleSetBy ?? "a person"}
              {s.ruleSetAt ? (
                <>
                  {" "}
                  on <LocalTime at={s.ruleSetAt} format="date" />
                </>
              ) : null}
              : &ldquo;{s.ruleReason}&rdquo;
            </p>
          ) : null}
          {manager ? <RulesForm audience={s.audienceRule} conversion={s.conversionRule} rules={ADS_RULES.map((r) => ({ value: r, label: RULE_WORDS[r].label }))} save={saveAdsSettingsAction} /> : null}
          <MoreAbout title="Narrow it further">
            <div className="growth-stack-tight" role="group" aria-label="Settings that narrow who is sent">
              <AdsSwitch name="yes_names_only" label={ADS_SETTING_WORDS.yesNamesOnly.label} description={ADS_SETTING_WORDS.yesNamesOnly.description} checked={s.yesNamesOnly} save={saveAdsSwitchAction} readOnly={!manager} />
              <AdsSwitch name="leave_out_eea" label={ADS_SETTING_WORDS.leaveOutEea.label} description={ADS_SETTING_WORDS.leaveOutEea.description} checked={s.leaveOutEea} save={saveAdsSwitchAction} readOnly={!manager} />
              <AdsSwitch name="click_ids_yes_only" label={ADS_SETTING_WORDS.clickIdsYesOnly.label} description={ADS_SETTING_WORDS.clickIdsYesOnly.description} checked={s.clickIdsYesOnly} save={saveAdsSwitchAction} readOnly={!manager} />
              <AdsSwitch name="meta_limited_data_use" label={ADS_SETTING_WORDS.metaLimitedDataUse.label} description={ADS_SETTING_WORDS.metaLimitedDataUse.description} checked={s.metaLimitedDataUse} save={saveAdsSwitchAction} readOnly={!manager} />
            </div>
          </MoreAbout>
        </div>
      </SettingsSection>
      <SettingsSection
        id="question"
        title="The question about ads"
        description={`What a form's tick, the preferences page and a person's Record a yes ask. ${ADS_COPY.questionLine}`}
        actions={<span className="growth-muted">Version {s.question.version}</span>}
      >
        <div className="growth-stack">
          {s.questionAsked ? (
            <ReleaseCard
              by={{ name: s.questionAsked.by ?? "An assistant" }}
              at={s.questionAsked.at}
              asks="change the question"
              release={
                manager
                  ? {
                      says: RELEASE_SAYS.adsQuestion,
                      release: { shape: "bare", act: releaseQuestionAction.bind(null, s.questionAsked.fingerprint) },
                      sendBack: { shape: "form", act: sendBackQuestionAction, fields: { fingerprint: s.questionAsked.fingerprint } },
                      reasonMax: QUESTION_SEND_BACK_MAX,
                      stays: "Every form that asks keeps the words below.",
                    }
                  : null
              }
            >
              <blockquote className="growth-waiting-note">{s.questionAsked.words ?? defaultQuestionWords}</blockquote>
              <p className="growth-muted">Until it is released, every form that asks and the preferences page keep the words below.</p>
            </ReleaseCard>
          ) : null}
          {connected.length ? (
            <span className="growth-marks" role="group" aria-label={`Connected: ${words(connected.map((p) => LIMITS[p].company))}`}>
              <span className="growth-muted">Connected</span>
              {connected.map((p) => (
                <ServiceName key={p} service={MARK_OF[NAMED_OF[p]]}>
                  {LIMITS[p].company}
                </ServiceName>
              ))}
            </span>
          ) : null}
          {unnamed.length ? (
            <Alert
              tone="warning"
              title={`Your words do not name ${words(unnamed.map((p) => LIMITS[p].company))}`}
              action={
                manager && !s.question.isDefault ? (
                  <DecideDialog label="Use the default words" title="Use the default words" sentence={`The question goes back to: \u201c${defaultQuestionWords}\u201d. A yes already given keeps the words it was given to.`} submit="Use them" action={saveAdsSettingsAction} fields={{ question: "" }} />
                ) : undefined
              }
            >
              {`A yes to these words never reaches ${words(unnamed.map((p) => LIMITS[p].company))}: a person is sent only to the platforms the words they agreed to named.`}
            </Alert>
          ) : null}
          <span className="growth-marks" role="group" aria-label="Platforms the question names">
            <span className="growth-muted">It names</span>
            {s.question.named.map((n) => (
              <ServiceName key={n} service={MARK_OF[n]}>
                {NAMED_WORDS[n]}
              </ServiceName>
            ))}
          </span>
          {manager ? <QuestionForm words={s.question.words} save={saveAdsSettingsAction} /> : <blockquote className="growth-ads-words">{s.question.words}</blockquote>}
        </div>
      </SettingsSection>
    </>
  );
}
