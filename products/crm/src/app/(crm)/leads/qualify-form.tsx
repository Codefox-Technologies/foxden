"use client";

import { useState } from "react";
import { useActionState } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { Field, Input } from "@/components/ui";
import { FormSection, ModalFooter } from "@/components/modal";
import { DealTermsFields, type PipelineOpt } from "../deals/deal-terms-fields";
import type { ConvertChoices } from "@/modules/deals/contacts";
import { qualifyLeadAction, type LeadActionState } from "./actions";
import { LEAD_LADDER, requiredKeys } from "@/modules/data-model/required-fields";
import { requiredLabel } from "@/components/required-label";
import { STAGE_KEY } from "@/modules/leads/stage-roles";

const CHOICE =
  "flex cursor-pointer items-start gap-2.5 rounded-xl border border-border px-3 py-2.5 text-sm hover:bg-[var(--fx-hover,var(--fx-accent-soft))] has-[:checked]:border-[var(--fx-accent)] has-[:checked]:bg-[var(--fx-accent-soft)]";
const MARK = "mt-0.5 size-4 shrink-0 accent-[var(--fx-accent-fill)]";

export function QualifyLeadForm({
  leadId,
  contactId,
  defaultTitle,
  defaultCompany,
  companies,
  pipelines,
  users,
  currencies,
  defaultCurrency,
  defaultOwnerId = "",
  name,
  choices = { opportunities: [], suggestedDealId: null, meetingMates: [] },
  rules = [],
}: {
  leadId: string;
  contactId: string;
  defaultTitle: string;
  defaultCompany: string;
  companies: Array<{ id: string; name: string }>;
  pipelines: PipelineOpt[];
  users: Array<{ id: string; name: string }>;
  currencies: string[];
  defaultCurrency: string;
  defaultOwnerId?: string;
  name: string;
  choices?: ConvertChoices;
  rules?: readonly string[];
}) {
  const companyNeeded =
    requiredKeys(rules, "lead", STAGE_KEY.converted, LEAD_LADDER).includes("companyId") || requiredKeys(rules, "deal").includes("companyId");
  const t = useTranslations("deals");
  const tl = useTranslations("leads");
  const tc = useTranslations("common");
  const [state, action, pending] = useActionState<LeadActionState, FormData>(
    qualifyLeadAction,
    {},
  );
  // React 19 resets this form on every submit, so a field survives a refusal only through `defaultValue`
  // (`lib/form-values`).
  const v = state.values;
  // An open opportunity is joined by default when it is the only one (or the only one carrying somebody from
  // this meeting); with several and no match nothing is picked. "new" makes a separate one.
  const { opportunities, suggestedDealId, meetingMates } = choices;
  const [target, setTarget] = useState(v?.target ?? suggestedDealId ?? (opportunities.length ? "" : "new"));
  const creating = target === "new";
  const joining = target !== "" && !creating;

  return (
    <form action={action} className="space-y-6">
      <input type="hidden" name="leadId" value={leadId} />
      <input type="hidden" name="contactId" value={contactId} />

      {opportunities.length ? (
        <FormSection title={tl("convert.where")}>
          <p className="text-xs text-muted-foreground">
            {tl(opportunities.length === 1 ? "convert.openOne" : "convert.openMany", { name, count: opportunities.length })}
          </p>
          <div role="radiogroup" aria-label={tl("convert.where")} className="grid gap-2">
            {opportunities.map((o) => (
              <label key={o.id} className={CHOICE}>
                <input type="radio" name="target" value={o.id} checked={target === o.id} onChange={() => setTarget(o.id)} required className={MARK} />
                <span className="min-w-0">
                  <span className="block font-medium">{tl("convert.addTo", { title: o.title })}</span>
                  <span className="block text-xs text-muted-foreground">
                    {o.stage} · {o.people.filter(Boolean).join(", ")}
                  </span>
                </span>
              </label>
            ))}
            <label className={CHOICE}>
              <input type="radio" name="target" value="new" checked={creating} onChange={() => setTarget("new")} required className={MARK} />
              <span>
                <span className="block font-medium">{tl("convert.createNew")}</span>
                <span className="block text-xs text-muted-foreground">{tl("convert.createNewHint")}</span>
              </span>
            </label>
          </div>
        </FormSection>
      ) : (
        <input type="hidden" name="target" value="new" />
      )}

      {meetingMates.length ? (
        <FormSection title={tl("convert.meetingTitle")}>
          <p className="text-xs text-muted-foreground">{tl("convert.meetingHint", { name, count: meetingMates.length })}</p>
          <div className="grid gap-2">
            {meetingMates.map((m) => (
              <label key={m.leadId} className={CHOICE}>
                <input type="checkbox" name="bring" value={m.leadId} defaultChecked className={MARK} />
                <span className="font-medium">{m.name}</span>
              </label>
            ))}
          </div>
        </FormSection>
      ) : null}

      {creating ? (
        <>
          <FormSection title={t("detail.sections.deal")}>
            <Field label={t("new.dealTitle")}>
              <Input name="title" required defaultValue={v?.title ?? defaultTitle} placeholder="Acme LLC" data-autofocus />
            </Field>
            <Field label={requiredLabel(tl("new.company"), companyNeeded)}>
              <Input
                name="company"
                required={companyNeeded}
                list="qualify-companies"
                defaultValue={v?.company ?? defaultCompany}
                autoComplete="off"
                placeholder="Pick an existing company or type a new one"
              />
              <datalist id="qualify-companies">
                {companies.map((c) => (
                  <option key={c.id} value={c.name} />
                ))}
              </datalist>
            </Field>
          </FormSection>

          {/*
           * The first stage may be the Pulse handoff trigger, where createDeal refuses an unassigned deal, so the
           * lead's owner is carried over.
           */}
          <DealTermsFields
            pipelines={pipelines}
            users={users}
            currencies={currencies}
            defaultCurrency={defaultCurrency}
            defaultOwnerId={defaultOwnerId}
            values={v}
            rules={rules}
          />
        </>
      ) : null}

      <ModalFooter
        label={joining ? tl("convert.join") : tl("qualify")}
        pendingLabel={joining ? tl("convert.joining") : tc("creating")}
        pending={pending}
        error={state.error}
      />
    </form>
  );
}
