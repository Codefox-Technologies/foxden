import { Fragment } from "react";
import { getTranslations } from "next-intl/server";
import { Select } from "@brand/react/controls";
import { DATE_FORMATS, formatDateAs } from "@/common/date-format";
import { ActionForm } from "@/components/action-form";
import { Field } from "@/components/ui";
import { businessTimeZone, features } from "@/config/env";
import { db } from "@/db/client";
import { DEFAULT_LEAD_NOUN, DEFAULT_OPPORTUNITY_NOUN, DEFAULT_PARTNER_NOUN, renameLead } from "@/modules/leads/noun";
import { getSettings } from "@/modules/settings/registry";
import { SaveRow, SettingsForms, SettingsSection } from "./components";
import { NounPreview } from "./noun-preview";
import { setCurrenciesAction, setDateFormatAction, setDefaultCurrencyAction, setFiscalYearStartAction, setNurtureAutoAction, setQuoteSellerDetailsAction, setQuoteTaxAction, setRecordNounsAction } from "./option-actions";

const inputCls = "fx-input";

const MONTHS = Array.from({ length: 12 }, (_, i) =>
  new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2000, i, 1))),
);

export async function WorkspaceOptions() {
  const [settings, t] = await Promise.all([getSettings(db), getTranslations("settings.currencies")]);
  const fyStart = settings.fiscalYearStartMonth - 1;
  const fyQuarters = [0, 3, 6, 9].map((k) => MONTHS[(fyStart + k) % 12]);
  const nounRows = [
    { name: "lead", record: "Lead", noun: settings.leadNoun, fallback: DEFAULT_LEAD_NOUN },
    { name: "opportunity", record: "Opportunity", noun: settings.opportunityNoun, fallback: DEFAULT_OPPORTUNITY_NOUN },
    ...(features.module("partners")
      ? [{ name: "partner", record: "Partner", noun: settings.partnerNoun, fallback: DEFAULT_PARTNER_NOUN }]
      : []),
  ];

  return (
    <>
        <SettingsSection
          id="lead-noun"
          title="What records are called"
          description="The words this workspace uses for a lead, an opportunity and a partner, on every screen."
          help={`Entries already on a timeline keep the word they were written with, and MCP tool names keep “lead”, “deal” and “partner”.${features.module("partners") ? " Partnership leads keep their own name." : ""}`}
        >
          <ActionForm action={setRecordNounsAction} className="space-y-4">
            <div className="grid items-center gap-x-4 gap-y-3 sm:grid-cols-[7rem_minmax(0,1fr)_minmax(0,1fr)_9rem]">
              <span className="hidden sm:block" />
              <span className="hidden text-xs font-medium text-muted-foreground sm:block">Singular</span>
              <span className="hidden text-xs font-medium text-muted-foreground sm:block">Plural</span>
              <span className="hidden text-xs font-medium text-muted-foreground sm:block">Article</span>
              {nounRows.map(({ name, record, noun, fallback }) => (
                <Fragment key={name}>
                  <span className="text-sm font-medium">{record}</span>
                  <input
                    key={`${name}s${noun.join()}`}
                    name={`${name}Singular`}
                    required
                    aria-label={`${record}, singular`}
                    defaultValue={noun[0]}
                    placeholder={fallback[0]}
                    className={inputCls}
                  />
                  <input
                    key={`${name}p${noun.join()}`}
                    name={`${name}Plural`}
                    required
                    aria-label={`${record}, plural`}
                    defaultValue={noun[1]}
                    placeholder={fallback[1]}
                    className={inputCls}
                  />
                  <Select key={`${name}a${noun.join()}`} name={`${name}Article`} aria-label={`${record}, article`} defaultValue={noun[2] ?? ""}>
                    <option value="">Automatic</option>
                    <option value="a">a</option>
                    <option value="an">an</option>
                  </Select>
                </Fragment>
              ))}
            </div>
            <SaveRow
              note={
                <p>
                  Shown as:{" "}
                  <NounPreview
                    sample={`New lead · 3 opportunities${features.module("partners") ? " · Upload a lead · Partners" : ""}`}
                    saved={{ leadNoun: settings.leadNoun, opportunityNoun: settings.opportunityNoun, partnerNoun: settings.partnerNoun }}
                  />
                  . Automatic
                  puts “an” before a vowel; choose one when the word is an acronym, as in “an RFQ”.
                </p>
              }
            />
          </ActionForm>
        </SettingsSection>
        <SettingsSection
          id="lead-nurture"
          title="Auto-nurture unanswered leads"
          description={renameLead(
            "Park a lead that has had too many outbound touches with no reply, so the company is not read as spam, then bring it back on its own.",
            settings.leadNoun,
          )}
          help="Calls, emails and LinkedIn messages count, from when the lead last became active (so a returned lead starts fresh). Leads parked by hand still come back on their come-back date whatever the switch says."
        >
          <ActionForm action={setNurtureAutoAction} className="space-y-4">
            <Field label="Auto-park">
              <Select key={String(settings.nurtureAutoEnabled)} name="enabled" defaultValue={settings.nurtureAutoEnabled ? "yes" : "no"}>
                <option value="no">Off</option>
                <option value="yes">On</option>
              </Select>
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Nurture after (touches)">
                <input
                  key={settings.nurtureAfterTouches}
                  name="afterTouches"
                  type="number"
                  inputMode="numeric"
                  min={3}
                  max={100}
                  required
                  defaultValue={settings.nurtureAfterTouches}
                  className={inputCls}
                />
              </Field>
              <Field label="Come back after (months)">
                <input
                  key={settings.nurturePeriodMonths}
                  name="periodMonths"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={24}
                  required
                  defaultValue={settings.nurturePeriodMonths}
                  className={inputCls}
                />
              </Field>
            </div>
            <SaveRow
              note={
                <p>
                  {settings.nurtureAutoEnabled
                    ? `A ${renameLead("lead", settings.leadNoun).toLowerCase()} with ${settings.nurtureAfterTouches} or more unanswered touches moves to Nurture, then returns after ${settings.nurturePeriodMonths} month${settings.nurturePeriodMonths === 1 ? "" : "s"}.`
                    : "Off: no lead is parked automatically. The two numbers still set the come-back for a lead parked by hand and for when you turn this on."}
                </p>
              }
            />
          </ActionForm>
        </SettingsSection>
        <SettingsSection
          id="date-format"
          title="Date format"
          description="How a date reads on every screen, on quotes and in the partner portal. Times stay on the 24-hour clock."
        >
          <ActionForm action={setDateFormatAction} className="space-y-4">
            <Field label="Dates read as">
              <Select key={settings.dateFormat} name="dateFormat" defaultValue={settings.dateFormat}>
                {DATE_FORMATS.map((format) => (
                  <option key={format} value={format}>
                    {`${format}, as ${formatDateAs(new Date(), format, businessTimeZone())}`}
                  </option>
                ))}
              </Select>
            </Field>
            <SaveRow />
          </ActionForm>
        </SettingsSection>
        <SettingsSection
          id="financial-year"
          title="Financial year"
          description="The month Year targets start in; quarters are counted from it. After changing it, set this year's and this quarter's targets again."
        >
          <ActionForm action={setFiscalYearStartAction} className="space-y-4">
            <Field label="Starts in">
              <Select
                key={settings.fiscalYearStartMonth}
                name="fiscalYearStartMonth"
                defaultValue={String(settings.fiscalYearStartMonth)}
              >
                {MONTHS.map((name, i) => (
                  <option key={name} value={String(i + 1)}>
                    {name}
                  </option>
                ))}
              </Select>
            </Field>
            <SaveRow
              note={
                <p>
                  Years run {MONTHS[fyStart]} to {MONTHS[(fyStart + 11) % 12]}; quarters start in{" "}
                  {fyQuarters.slice(0, 3).join(", ")} and {fyQuarters[3]}.
                </p>
              }
            />
          </ActionForm>
        </SettingsSection>
        <SettingsSection id="currencies" title={t("title")} description={t("listLine")}>
          <SettingsForms>
            <ActionForm action={setCurrenciesAction} className="space-y-4">
              <Field label={t("listLabel")} className="max-w-md">
                <input
                  name="currencies"
                  required
                  pattern="[A-Za-z]{3}([,\s]+[A-Za-z]{3})*"
                  title={t("listPattern")}
                  defaultValue={settings.currencies.join(", ")}
                  className={inputCls}
                />
              </Field>
              <SaveRow label={t("save")} note={<p>{t("listDescription")}</p>} />
            </ActionForm>
            {/* Two saves on purpose: a list that drops the default, and a default off the list, are both refused. */}
            <ActionForm action={setDefaultCurrencyAction} className="space-y-4">
              <Field label={t("defaultLabel")} className="max-w-40">
                <Select key={settings.defaultCurrency} name="defaultCurrency" required defaultValue={settings.defaultCurrency}>
                  {settings.currencies.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
              </Field>
              <SaveRow label={t("save")} note={<p>{t("defaultDescription")}</p>} />
            </ActionForm>
          </SettingsForms>
        </SettingsSection>
        <SettingsSection
          id="quote-tax"
          title="Tax and seller details on quotes"
          description="The tax on a new quote, and who the printed quote says it is from."
          help="The rate is stamped on each quote when it is made, so a change here leaves the quotes already sent as they are."
        >
          <SettingsForms>
            <ActionForm action={setQuoteTaxAction} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-[9rem_minmax(0,1fr)]">
                <Field label="Rate %">
                  <input
                    key={settings.quoteTaxPct}
                    name="quoteTaxPct"
                    defaultValue={settings.quoteTaxPct}
                    inputMode="decimal"
                    placeholder="15"
                    className={inputCls}
                  />
                </Field>
                <Field label="Called">
                  <input
                    key={settings.quoteTaxLabel}
                    name="quoteTaxLabel"
                    defaultValue={settings.quoteTaxLabel}
                    placeholder="VAT"
                    className={inputCls}
                  />
                </Field>
              </div>
              <SaveRow
                note={
                  <p>
                    {Number(settings.quoteTaxPct) > 0
                      ? `A quote made now shows ${settings.quoteTaxLabel} ${settings.quoteTaxPct}% between its net and its total.`
                      : "No tax line is shown on a quote. Set a rate above to add one."}
                  </p>
                }
              />
            </ActionForm>
            <ActionForm action={setQuoteSellerDetailsAction} className="space-y-4">
              <Field label="Seller details">
                <textarea
                  key={settings.quoteSellerDetails}
                  name="quoteSellerDetails"
                  rows={4}
                  maxLength={500}
                  defaultValue={settings.quoteSellerDetails}
                  placeholder={"Acme Instruments Ltd\n1 Example Street, Springfield\nCompany no. 01234567 · VAT 123456789"}
                  className="fx-textarea"
                />
              </Field>
              <SaveRow
                note={
                  <p>
                    {settings.quoteSellerDetails
                      ? "Printed under the brand name on every quote, line for line, a quote already sent shows the new lines the next time it is opened. Every brand's quotes carry the same ones."
                      : "Nothing is printed under the brand name. Add the legal name, address, and registration and tax numbers a customer's accounts team asks for."}
                  </p>
                }
              />
            </ActionForm>
          </SettingsForms>
        </SettingsSection>
    </>
  );
}
