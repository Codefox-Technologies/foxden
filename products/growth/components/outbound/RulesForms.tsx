"use client";

import { useRef } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass, Select } from "@/packages/brand/react/controls";
import { Switch } from "@/packages/brand/react/Choice";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Input, NumberInput, Textarea } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";
import { HEAD } from "@/lib/brand/head";
import { RULE_CARRY_WORDS, RULE_KIND_WORDS, RULE_PAGE, RULE_PARTS } from "@/lib/outbound/words";

/**
 * Run with `via: "screen"`: the loosening side of a change is a manager's here, and the store refuses it
 * through a tool.
 */

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

const saved = (state: ActionState) => {
  toast(state.notice ?? "Saved.", { tone: "success" });
};

export function SwitchOnPreset({ region, switchOn }: { region: string; switchOn: Run }) {
  const router = useRouter();
  return (
    <ActionForm
      action={switchOn}
      onSuccess={(state) => {
        saved(state);
        router.refresh();
      }}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass()} pendingLabel="Switching on…">
            Switch on
          </SubmitButton>
        </FormActions>
      }
    >
      <input type="hidden" name="region" value={region} />
    </ActionForm>
  );
}

const KIND_OPTIONS = Object.entries(RULE_KIND_WORDS).map(([value, label]) => ({ value, label }));
const ENQUIRY_MONTHS = [1, 2, 3, 6, 9, 12, 18, 24, 36, 60, 120];

export function RuleChangeForm({
  rule,
  save,
}: {
  rule: {
    electronic: { cold_named: string; cold_role: string; cold_individual: string; unknown_subscriber: string; customer: string; enquired_months: number | null };
    tracking: string;
    must_carry: { postal_address: boolean; contact_details: boolean; ad_notice: string | null; source_line: boolean; objection_line: boolean; privacy_link: boolean; consent_ask: string | null };
    opt_out_days: number;
  };
  save: Run;
}) {
  const router = useRouter();
  const months = [...new Set([...ENQUIRY_MONTHS, ...(rule.electronic.enquired_months ? [rule.electronic.enquired_months] : [])])].sort((a, b) => a - b);
  return (
    <ActionForm
      action={save}
      onSuccess={(state) => {
        saved(state);
        router.refresh();
      }}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">
            Save
          </SubmitButton>
        </FormActions>
      }
    >
      <div className="growth-stack">
        <Field label={RULE_PARTS.cold_named}>
          <Select name="cold_named" defaultValue={rule.electronic.cold_named} search={false}>
            {KIND_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={RULE_PARTS.cold_role}>
          <Select name="cold_role" defaultValue={rule.electronic.cold_role} search={false}>
            {KIND_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={RULE_PARTS.cold_individual}>
          <Select name="cold_individual" defaultValue={rule.electronic.cold_individual} search={false}>
            {KIND_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={RULE_PARTS.unknown_subscriber}>
          <Select name="unknown_subscriber" defaultValue={rule.electronic.unknown_subscriber} search={false}>
            <option value="as_individual">{RULE_PARTS.as_individual}</option>
            <option value="as_corporate">{RULE_PARTS.as_corporate}</option>
          </Select>
        </Field>
        <Field label={RULE_PARTS.customer}>
          <Select name="customer" defaultValue={rule.electronic.customer} search={false}>
            <option value="allowed">{RULE_PARTS.allowed}</option>
            <option value="not_allowed">{RULE_PARTS.not_allowed}</option>
          </Select>
        </Field>
        <Field label={RULE_PARTS.enquired_months}>
          <Select name="enquired_months" defaultValue={rule.electronic.enquired_months === null ? "none" : String(rule.electronic.enquired_months)} search={false}>
            <option value="none">{RULE_PARTS.no_limit}</option>
            {months.map((m) => (
              <option key={m} value={m}>
                {RULE_PARTS.months(m)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={RULE_PARTS.tracking}>
          <Select name="tracking" defaultValue={rule.tracking} search={false}>
            <option value="allowed">{RULE_PARTS.tracking_allowed}</option>
            <option value="never">{RULE_PARTS.tracking_never}</option>
          </Select>
        </Field>
        <fieldset className="growth-stack-tight">
          <legend className="growth-muted">What every message carries, besides who it is from and how to stop</legend>
          <Switch name="postal_address" label={RULE_CARRY_WORDS.postal_address} defaultChecked={rule.must_carry.postal_address} />
          <Switch name="contact_details" label={RULE_CARRY_WORDS.contact_details} defaultChecked={rule.must_carry.contact_details} />
          <Switch name="source_line" label={RULE_CARRY_WORDS.source_line} defaultChecked={rule.must_carry.source_line} />
          <Switch name="objection_line" label={RULE_CARRY_WORDS.objection_line} defaultChecked={rule.must_carry.objection_line} />
          <Switch name="privacy_link" label={RULE_CARRY_WORDS.privacy_link} defaultChecked={rule.must_carry.privacy_link} />
          <Field label={RULE_CARRY_WORDS.ad_notice} hint="Empty: no such line.">
            <Input name="ad_notice" defaultValue={rule.must_carry.ad_notice ?? ""} maxLength={300} />
          </Field>
          <Field label={RULE_CARRY_WORDS.consent_ask} hint="Needed while any cold kind asks first; empty clears it.">
            <Textarea name="consent_ask" defaultValue={rule.must_carry.consent_ask ?? ""} rows={3} maxLength={1000} />
          </Field>
        </fieldset>
        <Field label={RULE_PARTS.stop_days} hint={`Shown with the sources. ${HEAD.name} stops at once whatever this says.`}>
          <NumberInput name="opt_out_days" defaultValue={String(rule.opt_out_days)} min={0} max={60} step={1} />
        </Field>
        <Field label="A note kept with this version" hint="Optional.">
          <Input name="note" maxLength={500} />
        </Field>
      </div>
    </ActionForm>
  );
}

/** A record only. */
export function NoteCheckedForm({ save }: { save: Run }) {
  const router = useRouter();
  return (
    <ActionForm
      action={save}
      onSuccess={(state) => {
        saved(state);
        router.refresh();
      }}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass()} pendingLabel="Saving…">
            {RULE_PAGE.noteSave}
          </SubmitButton>
        </FormActions>
      }
    >
      <div className="growth-stack">
        <p className="growth-muted">{RULE_PAGE.noteLine}</p>
        <Field label={RULE_PAGE.noteLabel}>
          <Input name="note" maxLength={500} required />
        </Field>
        <Field label={RULE_PAGE.noteFile} hint="Optional.">
          <Input name="library_file_id" maxLength={80} />
        </Field>
      </div>
    </ActionForm>
  );
}

/** Its versions stay as the record. */
export function TurnOffRule({ region, turnOff }: { region: string; turnOff: Run }) {
  const router = useRouter();
  const confirm = useConfirm();
  const asked = useRef(false);
  return (
    <ActionForm
      action={turnOff}
      onSuccess={(state) => {
        saved(state);
        router.refresh();
      }}
      onSubmit={(event) => {
        if (asked.current) return;
        event.preventDefault();
        const form = event.currentTarget;
        void confirm({ title: RULE_PAGE.turnOffTitle, message: RULE_PAGE.turnOffLine(region), confirmLabel: RULE_PAGE.turnOffConfirm, cancelLabel: "Keep it", tone: "danger" }).then((ok) => {
          if (!ok) return;
          asked.current = true;
          form.requestSubmit();
          asked.current = false;
        });
      }}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant: "danger" })} pendingLabel="Turning off…">
            {RULE_PAGE.turnOff}
          </SubmitButton>
        </FormActions>
      }
    >
      <input type="hidden" name="region" value={region} />
    </ActionForm>
  );
}
