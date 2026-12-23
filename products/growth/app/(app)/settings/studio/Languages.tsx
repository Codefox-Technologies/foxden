import { Chip } from "@/packages/brand/react/controls";
import { SettingsRow } from "@/packages/brand/react/Frame";
import { SettingItem, SettingItems } from "@/components/settings/SettingItem";
import { SettingsSection } from "@/components/settings/Section";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { KNOWN_LANGUAGES, languageLabel, LANGUAGE_LIMITS } from "@/lib/languages/codes";
import { listLanguages } from "@/lib/languages/languages";
import { LANGUAGES_COPY } from "@/lib/languages/words";
import { footerWordsOf } from "@/lib/languages/footer";
import { LIMITS } from "@/lib/design/document";
import { saveFooterWordsAction, setDefaultLanguageAction, turnOffLanguageAction, turnOnLanguageAction } from "./language-actions";
import { DefaultLanguageForm, FooterWordsForm, TurnOffLanguageForm, TurnOnLanguageForm } from "./LanguagesForms";
import { MoreAbout } from "@/components/shell/MoreAbout";


export async function Languages({ user }: { user: User }) {
  const manager = canManage(user) && user.kind !== "agent";
  const { languages, rows } = await listLanguages(getDb());
  const off = KNOWN_LANGUAGES.filter((l) => !languages.on.includes(l.code)).map((l) => ({ code: l.code, label: languageLabel(l.code) }));
  const full = languages.on.length >= LANGUAGE_LIMITS.on;
  const footers = await Promise.all(languages.on.map((code) => footerWordsOf(getDb(), code)));
  return (
    <>
      <SettingsSection id="languages" title={LANGUAGES_COPY.title} description={LANGUAGES_COPY.whatItDoes}>
        <div className="growth-stack">
          <SettingItems label="Languages on">
            {rows.map((r) => (
              <SettingItem
                key={r.code}
                title={r.label}
                sub={LANGUAGES_COPY.counts(r.counts)}
                aside={
                  r.isDefault ? (
                    <Chip size="sm" tone="neutral">
                      {LANGUAGES_COPY.isDefault}
                    </Chip>
                  ) : undefined
                }
                actions={!r.isDefault && manager ? <TurnOffLanguageForm code={r.code} label={LANGUAGES_COPY.turnOff} run={turnOffLanguageAction} /> : undefined}
              />
            ))}
          </SettingItems>
          {manager ? (
            full || !off.length ? (
              <p className="growth-muted">{full ? LANGUAGES_COPY.limit : LANGUAGES_COPY.noneToAdd}</p>
            ) : (
              <TurnOnLanguageForm options={off} label={LANGUAGES_COPY.addLabel} action={LANGUAGES_COPY.add} run={turnOnLanguageAction} />
            )
          ) : (
            <p className="growth-muted">{LANGUAGES_COPY.manageOnly}</p>
          )}
          {manager && rows.length > 1 ? (
            <DefaultLanguageForm
              current={languages.default}
              options={rows.map((r) => ({ code: r.code, label: r.label }))}
              label={LANGUAGES_COPY.defaultLabel}
              hint={LANGUAGES_COPY.defaultHint}
              save={setDefaultLanguageAction}
            />
          ) : null}
          <MoreAbout title="Who reads which language">
            <p>{LANGUAGES_COPY.whoGetsIt}</p>
            <p>{LANGUAGES_COPY.rtl}</p>
          </MoreAbout>
          <p className="growth-muted growth-measure">{LANGUAGES_COPY.yours}</p>
        </div>
      </SettingsSection>
      <SettingsSection id="footer" title={LANGUAGES_COPY.footerTitle} description={LANGUAGES_COPY.footerLine}>
        <div className="growth-stack">
          {footers.map((f) =>
            manager ? (
              <FooterWordsForm
                key={f.language}
                code={f.language}
                label={languageLabel(f.language)}
                why={f.words.why}
                unsubscribe={f.words.unsubscribe}
                // Only a borrowed footer says whose words it shows.
                hint={f.own ? null : LANGUAGES_COPY.footerBorrowed(languageLabel(languages.default))}
                save={saveFooterWordsAction}
                limits={{ why: LIMITS.why, unsubscribe: LIMITS.unsubscribe }}
              />
            ) : (
              <SettingsRow key={f.language} label={languageLabel(f.language)} hint={f.own ? `${f.words.why} ${f.words.unsubscribe}.` : LANGUAGES_COPY.footerBorrowed(languageLabel(languages.default))} />
            ),
          )}
        </div>
      </SettingsSection>
    </>
  );
}
