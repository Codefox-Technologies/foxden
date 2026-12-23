import { Settings2 } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { Popup } from "@/components/popup";
import { Field } from "@/components/ui";
import { features } from "@/config/env";
import { db } from "@/db/client";
import { renameLead } from "@/modules/leads/noun";
import { intakeBlocker } from "@/modules/portal/intake";
import { LADDER_RUNGS } from "@/modules/portal/ladder";
import { getSettings } from "@/modules/settings/registry";
import { SaveRow, SettingsForms, SettingsSection } from "../settings/components";
import { setPartnerCommissionPoolAction, setPartnerLeadFormAction, setPartnerTermsNoteAction, setPortalShowDealValueAction, setPortalStepWordsAction, setReferralAlertEmailAction, setReferralPeriodAction } from "../settings/option-actions";

const checkCls = "mt-0.5 size-4 shrink-0 accent-[var(--fx-accent-fill)]";
const inputCls = "fx-input";

export async function ProgrammeSettings() {
  const settings = await getSettings(db);
  const uploadBlocker = intakeBlocker();

  return (
    <Popup
      size="default"
      icon={<Settings2 className="size-4" aria-hidden />}
      label="Programme settings"
      title="Partner programme"
      description="What a partner earns, how they send a lead, and what their portal shows."
      dialogSize="lg"
    >
      <div className="space-y-5">
        <SettingsSection
          id="partner-form"
          title="Partner referral form"
          description={renameLead("The form a partner fills in to upload a lead from the portal.", settings.leadNoun)}
          help={renameLead(
            "Its form key in Forms. Blank means the portal offers no Upload a lead page. The form must name this instance's address in its Allowed origins, or the browser will not draw it.",
            settings.leadNoun,
          )}
        >
          <ActionForm action={setPartnerLeadFormAction} className="space-y-4">
            <Field label="Form key">
              <input name="formKey" defaultValue={settings.partnerLeadForm} placeholder="partner-lead" className={inputCls} />
            </Field>
            <SaveRow
              note={settings.partnerLeadForm && uploadBlocker ? (
                  <p className="text-xs font-medium text-danger-600" role="alert">
                    {renameLead(
                      uploadBlocker === "forms_origin"
                        ? "Partners cannot see Upload a lead yet: this server does not know where the form lives. Set PAMPAS_ORIGIN (or CODEFOX_APEX) in its environment and restart it."
                        : "Partners cannot see Upload a lead yet: every upload arrives through the website webhook, and this server has no secret for it. Set WEBSITE_WEBHOOK_SECRET (the secret Pampas' Fennec pairing signs each upload with) in its environment and restart it.",
                      settings.leadNoun,
                    )}
                  </p>
                ) : (
                  <p>
                    {renameLead(
                      settings.partnerLeadForm
                        ? "Partners see Upload a lead in their portal navigation."
                        : "Partners see no Upload a lead page.",
                      settings.leadNoun,
                    )}
                  </p>
                )
              }
            />
          </ActionForm>
        </SettingsSection>
        <SettingsSection
          id="referral-alerts"
          title="Referral alert inbox"
          description={renameLead("Who is emailed the moment a partner uploads a lead.", settings.leadNoun)}
          help={renameLead(
            // The pop-up needs web push.
            `Blank sends no mail; ${features.push() ? "the browser pop-up still shows and " : ""}the lead is created either way.`,
            settings.leadNoun,
          )}
        >
          <ActionForm action={setReferralAlertEmailAction} className="space-y-4">
            <Field label="Email address">
              <input
                name="inbox"
                type="email"
                defaultValue={settings.referralAlertEmail}
                placeholder="sales@yourcompany.com"
                className={inputCls}
              />
            </Field>
            <SaveRow
              note={settings.referralAlertEmail && !features.email() ? (
                  <p className="text-xs font-medium text-danger-600" role="alert">
                    Nothing is mailed to {settings.referralAlertEmail}: this server has no mail provider. Set RESEND_API_KEY
                    in its environment and restart it.
                  </p>
                ) : (
                  <p>
                    {settings.referralAlertEmail
                      ? `Referrals are mailed to ${settings.referralAlertEmail}.`
                      : "No mail is sent for a partner referral."}
                  </p>
                )
              }
            />
          </ActionForm>
        </SettingsSection>
        <SettingsSection
          id="partner-commission"
          title="Partner commission"
          description="What a referral partner earns, and what they are told about it."
          help="A partner's share comes out of the pool, and the opportunity shows what is left as the sales share: a 10% pool is 4% partner and 6% sales. A change reaches every opportunity and every partner at once."
        >
          <SettingsForms>
            <ActionForm action={setPartnerCommissionPoolAction} className="space-y-4">
              <Field label="Pool %" className="max-w-40">
                <input
                  name="poolPct"
                  type="number"
                  // Loose enough for every pool the registry takes, which MCP can store to two decimals.
                  step="any"
                  min="0"
                  max="100"
                  required
                  defaultValue={String(settings.partnerCommissionPoolPct)}
                  className={inputCls}
                />
              </Field>
              <SaveRow
                note={
                  <p>
                    0 to 100, up to two decimals. 0 means no pool: a share can be anything up to 100 and no sales share is
                    shown. A share already confirmed keeps its number while the sales share beside it follows the pool, so a
                    pool lowered below it shows that deal a negative sales share.
                  </p>
                }
              />
            </ActionForm>
            <ActionForm action={setReferralPeriodAction} className="space-y-4">
              <Field label="Months" className="max-w-40">
                <input
                  name="periodMonths"
                  type="number"
                  step="1"
                  min="1"
                  max="120"
                  required
                  defaultValue={String(settings.referralPeriodMonths)}
                  className={inputCls}
                />
              </Field>
              <SaveRow
                note={
                  <p>
                    How many months a referral earns commission, counted from the date revenue is first collected from the
                    client. A deal&apos;s end date, its payouts&apos; past-period flags and the windows on the partner portal
                    all follow it.
                  </p>
                }
              />
            </ActionForm>
            <ActionForm action={setPartnerTermsNoteAction} className="space-y-4">
              <Field label="Condition">
                <input
                  name="termsNote"
                  maxLength={200}
                  defaultValue={settings.partnerTermsNote}
                  placeholder="as long as the partner agreement is in force"
                  className={inputCls}
                />
              </Field>
              <SaveRow
                note={
                  <p>
                    The end of the sentence partners read on the portal: “Commission runs for{" "}
                    {settings.referralPeriodMonths} month{settings.referralPeriodMonths === 1 ? "" : "s"} from the date we
                    first collect revenue, …”. Leave off the full stop; the sentence supplies one. Blank states the period
                    alone.
                  </p>
                }
              />
            </ActionForm>
          </SettingsForms>
        </SettingsSection>
        <SettingsSection
          id="portal"
          title="Partner portal"
          description="What a referral partner sees about a deal they introduced, from the Qualified stage onward."
        >
          <ActionForm action={setPortalShowDealValueAction} className="space-y-4">
            <label className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                name="showDealValue"
                defaultChecked={settings.portalShowDealValue}
                className={checkCls}
              />
              <span>
                <span className="font-semibold">Partners see deal value</span>
                <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                  On, a partner sees what each deal they referred is worth, which is what their
                  commission is a percentage of. Off, they see a count of deals and their own
                  payouts, and no deal values at all.
                </span>
              </span>
            </label>
            <SaveRow />
          </ActionForm>
          <ActionForm action={setPortalStepWordsAction} className="mt-6 space-y-3">
            <label className="block text-sm">
              <span className="font-semibold">Step names partners read</span>
              <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                Comma-separated “step=Name” pairs, e.g. discovery_held=Site survey done. Steps: {LADDER_RUNGS.join(", ")}.
                A step left out reads your own stage name where you renamed it, else the portal&apos;s.
              </span>
              <input name="portalStepWords" defaultValue={settings.portalStepWords.join(", ")} className={`${inputCls} mt-2 w-full`} />
            </label>
            <SaveRow />
          </ActionForm>
        </SettingsSection>
      </div>
    </Popup>
  );
}
