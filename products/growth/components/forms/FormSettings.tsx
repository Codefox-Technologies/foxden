"use client";

import { useState } from "react";
import NextLink from "next/link";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { CheckboxGroup, Switch } from "@/packages/brand/react/Choice";
import { Button, buttonClass, IconButton, Select } from "@/packages/brand/react/controls";
import { Field, FormActions, FormSection } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { Link } from "@/packages/brand/react/Link";
import { ReadOnlyNote } from "@/packages/brand/react/Notice";
import { ServiceMark } from "@/packages/brand/react/ServiceMark";
import { MultiSelect, TagInput } from "@/packages/brand/react/TagInput";
import { toast } from "@/packages/brand/react/Toaster";
import type { FormInput } from "@/lib/forms/forms";
import { ADDRESS_FIELD_LIMITS } from "@/lib/forms/params";
import { ADDRESS_FIELDS_COPY, FORM_LIMITS, FORM_RECORD_COPY, POSTS_COPY } from "@/lib/forms/words";

/** Only the part that is not built in Pampas: the questions, the words and the look are changed there. */

export interface FormSettingsDraft {
  name: string;
  topicMode: "one" | "choose";
  topicIds: string[];
  tags: string[];
  asksAds: boolean;
  addressFields: Array<{ param: string; field: string }>;
  signupDestinationIds: string[];
  leaveOutPeople: boolean;
}

export function FormSettings({
  initial,
  topics,
  made,
  destinations,
  save,
  lead = true,
}: {
  initial: FormSettingsDraft;
  /** Live topics, and the form's own even when archived. */
  topics: ReadonlyArray<{ id: string; name: string }>;
  /** Made on Pampas: the topics people choose among are then part of the form there. */
  made: boolean;
  destinations: ReadonlyArray<{ id: string; name: string; kind: string; service?: string }>;
  save: (input: FormInput) => Promise<ActionState>;
  /** Save is the page's main action, unless something above it waits for this viewer's decision. */
  lead?: boolean;
}) {
  const [d, setD] = useState<FormSettingsDraft>(initial);
  const set = <K extends keyof FormSettingsDraft>(key: K, value: FormSettingsDraft[K]) => setD((was) => ({ ...was, [key]: value }));
  const chosen = d.topicIds.map((id) => topics.find((t) => t.id === id)?.name).filter((n): n is string => Boolean(n));
  const input = (): FormInput => ({
    name: d.name,
    // The topics people choose among are sent only while the form is not made yet: after, Pampas holds the
    // choice.
    ...(d.topicMode === "one" ? { topicIds: d.topicIds.slice(0, 1) } : made ? {} : { topicIds: d.topicIds }),
    tags: d.tags,
    asksAds: d.asksAds,
    // A row left with no parameter is not kept.
    addressFields: d.addressFields.filter((a) => a.param.trim() || a.field.trim()),
    signupDestinationIds: d.signupDestinationIds,
    leaveOutPeople: d.leaveOutPeople,
  });
  return (
    <ActionForm
      action={async () => save(input())}
      className="growth-stack"
      onSuccess={(state) => toast(state.notice ?? "Saved.", { tone: "success" })}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant: lead ? "primary" : "secondary" })} pendingLabel="Saving...">
            Save
          </SubmitButton>
        </FormActions>
      }
    >
      <FormSection stacked title="What it is for">
        <Field label="Form's name" required>
          <Input value={d.name} onValueChange={(v) => set("name", v)} maxLength={FORM_LIMITS.name} />
        </Field>
        {d.topicMode === "one" ? (
          <Field label="Topic" hint="Everyone who signs up joins it, once they confirm their address by email.">
            <Select value={d.topicIds[0] ?? ""} onChange={(e) => set("topicIds", [e.currentTarget.value])}>
              {topics.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : made ? (
          <ReadOnlyNote>{FORM_RECORD_COPY.topicsChosen(chosen)}</ReadOnlyNote>
        ) : (
          <CheckboxGroup
            label="Topics they choose from"
            value={d.topicIds}
            onValueChange={(v) => set("topicIds", topics.map((t) => t.id).filter((id) => (v as string[]).includes(id)))}
            options={topics.map((t) => ({ value: t.id, label: t.name }))}
          />
        )}
      </FormSection>

      <FormSection stacked title="Tags" description="Given to everyone who signs up here, so a segment or a journey can pick them out.">
        <TagInput aria-label="Tags" placeholder="Add a tag" value={d.tags} onValueChange={(v) => set("tags", v.slice(0, FORM_LIMITS.tags))} />
      </FormSection>

      <FormSection stacked title={ADDRESS_FIELDS_COPY.title} description={ADDRESS_FIELDS_COPY.description}>
        {d.addressFields.length ? (
          <ul className="growth-form-fields" aria-label={ADDRESS_FIELDS_COPY.title}>
            {d.addressFields.map((a, i) => (
              <li key={i} className="growth-form-field growth-form-address">
                <Field label={ADDRESS_FIELDS_COPY.param}>
                  <Input value={a.param} onValueChange={(v) => set("addressFields", d.addressFields.map((x, j) => (j === i ? { ...x, param: v.toLowerCase() } : x)))} maxLength={ADDRESS_FIELD_LIMITS.param} />
                </Field>
                <Field label={ADDRESS_FIELDS_COPY.field}>
                  <Input value={a.field} onValueChange={(v) => set("addressFields", d.addressFields.map((x, j) => (j === i ? { ...x, field: v } : x)))} maxLength={ADDRESS_FIELD_LIMITS.field} />
                </Field>
                <IconButton aria-label={ADDRESS_FIELDS_COPY.remove(a.param)} variant="ghost" onClick={() => set("addressFields", d.addressFields.filter((_, j) => j !== i))}>
                  <Icon name="trash" />
                </IconButton>
              </li>
            ))}
          </ul>
        ) : null}
        {d.addressFields.length < ADDRESS_FIELD_LIMITS.count ? (
          <div className="growth-chips">
            <Button type="button" size="sm" onClick={() => set("addressFields", [...d.addressFields, { param: "", field: "" }])}>
              <Icon name="plus" /> {ADDRESS_FIELDS_COPY.add}
            </Button>
          </div>
        ) : null}
      </FormSection>

      {destinations.length || d.signupDestinationIds.length ? (
        <FormSection stacked title={POSTS_COPY.signups}>
          <Field label={POSTS_COPY.destinations}>
            <MultiSelect
              options={destinations.map((x) => ({ value: x.id, label: x.name, detail: x.kind }))}
              renderOption={(o) => {
                const service = destinations.find((x) => x.id === o.value)?.service;
                return (
                  <span className="growth-form-dest">
                    {service === "slack" || service === "teams" ? <ServiceMark service={service} size={18} /> : <Icon name="webhook" size={18} />}
                    <span className="growth-form-dest-text">
                      <span>{o.label}</span>
                      {o.detail ? <small>{o.detail}</small> : null}
                    </span>
                  </span>
                );
              }}
              value={d.signupDestinationIds}
              onValueChange={(ids) => set("signupDestinationIds", ids)}
              max={10}
              emptyText={POSTS_COPY.none}
            />
          </Field>
          <Switch label={POSTS_COPY.leaveOut} description={POSTS_COPY.signupsLeaveOutHint} checked={d.leaveOutPeople} onCheckedChange={(on) => set("leaveOutPeople", on)} />
        </FormSection>
      ) : null}

      <FormSection stacked title="Ads">
        <Switch label="Ask about ads" description={FORM_RECORD_COPY.adsHint} checked={d.asksAds} onCheckedChange={(on) => set("asksAds", on)} />
        <p className="growth-muted">
          <Link asChild>
            <NextLink href="/settings/privacy#ads">The question's words are in Settings</NextLink>
          </Link>
        </p>
      </FormSection>
    </ActionForm>
  );
}
