import type { Metadata } from "next";
import { Facts } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/components/settings/Section";
import { Meter } from "@/packages/brand/react/Notice";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { MoreAbout } from "@/components/shell/MoreAbout";
import { AiSettingsForm } from "@/components/listening/AiSettingsForm";
import { AnsweringForm, ForgottenList, WatchLimitsForm } from "@/components/listening/ListeningSettingsForms";
import { AI_WORDS, aiNotReady } from "@/lib/ai/client";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { isRefused } from "@/lib/access/manage";
import { aiMonth } from "@/lib/listening/ai-runs";
import { AI_COPY } from "@/lib/listening/ai-words";
import { listForgottenAuthors } from "@/lib/listening/forget";
import { getListeningSettings, usdOf } from "@/lib/listening/settings";
import { ANSWER_BY_WORDS, durationWords, SETTINGS_COPY } from "@/lib/listening/words";
import { removeForgottenAuthorAction, saveListeningSettingsAction } from "./actions";

export const metadata: Metadata = { title: "Listening" };
export const dynamic = "force-dynamic";

export default async function ListeningSettingsPage() {
  const user = await requirePageUser();
  const db = getDb();
  const manager = canManage(user) && user.kind !== "agent";
  const now = new Date();
  const [settings, forgotten, month, notReady] = await Promise.all([getListeningSettings(db), manager ? listForgottenAuthors(db, user) : Promise.resolve([]), aiMonth(db, now), aiNotReady("fast")]);
  const authors = isRefused(forgotten) ? [] : forgotten;
  return (
    <SettingsFrame user={user} current="listening">
      <SettingsSection id="watch-limits" title="Watch list limits" description="More words can increase search costs. Your provider’s own limits still apply. Pause items before lowering either limit below current use.">
        {manager ? (
          <WatchLimitsForm items={settings.watchItemsLimit} words={settings.watchWordsLimit} save={saveListeningSettingsAction} />
        ) : (
          <Facts columns={1} items={[
            { label: "Active items", value: String(settings.watchItemsLimit) },
            { label: "Words across active items", value: String(settings.watchWordsLimit) },
          ]} />
        )}
      </SettingsSection>
      <SettingsSection id="ai" title={SETTINGS_COPY.aiTitle} description={SETTINGS_COPY.aiLine}>
        <div className="growth-stack">
          <Meter
            className="growth-field-column"
            value={month.micro}
            max={Math.max(month.limitMicro, 1)}
            label={AI_COPY.thisMonth}
            aria-valuetext={AI_COPY.meterValue(month.read, usdOf(month.micro), usdOf(month.limitMicro))}
          />
          {month.stop === "limit" ? <p className="growth-muted">{AI_COPY.limitReached(now)}</p> : null}
          {notReady ? <p className="growth-muted">{AI_WORDS[notReady]}</p> : null}
          {manager ? (
            <AiSettingsForm intents={settings.intents} aiOn={settings.aiOn} limitUsd={usdOf(settings.aiMonthLimitMicro)} perItem={settings.aiDailyPerItem} ready={!notReady} save={saveListeningSettingsAction} />
          ) : (
            <Facts
              columns={1}
              items={[
                ...(notReady ? [] : [{ label: SETTINGS_COPY.aiSwitch, value: settings.aiOn ? "On" : "Off" }]),
                { label: SETTINGS_COPY.aiLimit, value: `${usdOf(settings.aiMonthLimitMicro)} USD` },
                { label: "Intents", value: settings.intents.join(", ") || "None" },
                { label: SETTINGS_COPY.aiPerItem, value: settings.aiDailyPerItem.toLocaleString("en-GB") },
              ]}
            />
          )}
        </div>
      </SettingsSection>
      <SettingsSection id="answering" title={SETTINGS_COPY.answerTitle} description={SETTINGS_COPY.answerLine}>
        {manager ? (
          <AnsweringForm answerBy={settings.answerBy} replyLineMinutes={settings.replyLineMinutes} breachMinutes={settings.breachMinutes} save={saveListeningSettingsAction} />
        ) : (
          <Facts
            columns={1}
            items={[
              { label: SETTINGS_COPY.answerBy, value: ANSWER_BY_WORDS[settings.answerBy] },
              { label: SETTINGS_COPY.replyLine, value: durationWords(settings.replyLineMinutes) },
              { label: SETTINGS_COPY.breach, value: durationWords(settings.breachMinutes) },
            ]}
          />
        )}
      </SettingsSection>
      {manager ? (
        <SettingsSection id="forgotten" title={SETTINGS_COPY.forgottenTitle} description={SETTINGS_COPY.forgottenLine}>
          {authors.length ? (
            <MoreAbout title={authors.length === 1 ? "1 forgotten author" : `${authors.length} forgotten authors`}>
              <ForgottenList authors={authors.map((a) => ({ ...a, forgottenAt: a.forgottenAt.toISOString() }))} remove={removeForgottenAuthorAction} />
            </MoreAbout>
          ) : (
            <p className="growth-muted">{SETTINGS_COPY.forgottenNone}</p>
          )}
        </SettingsSection>
      ) : (
        <p className="growth-muted">{SETTINGS_COPY.readOnly}</p>
      )}
    </SettingsFrame>
  );
}
