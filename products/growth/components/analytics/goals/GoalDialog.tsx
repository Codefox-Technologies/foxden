"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { RadioCards } from "@/packages/brand/react/Choice";
import { Combobox } from "@/packages/brand/react/Combobox";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Input, NumberInput } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";

export interface GoalStart {
  name: string;
  kind: "event" | "page" | "signup";
  eventName: string;
  propKey: string;
  propValue: string;
  path: string;
  formId: string;
  valueKind: "none" | "fixed" | "event";
  value: number | null;
  currency: string;
  siteId: string;
}
export const EMPTY_GOAL: GoalStart = { name: "", kind: "event", eventName: "", propKey: "", propValue: "", path: "", formId: "", valueKind: "none", value: null, currency: "USD", siteId: "" };

/** A page with `*` at its end matches anything after it. */
export function GoalDialog({
  trigger,
  title,
  start,
  events,
  forms,
  sites,
  currencies,
  save,
  inRow = false,
}: {
  inRow?: boolean;
  trigger: string;
  title: string;
  start: GoalStart;
  events: readonly string[];
  forms: ReadonlyArray<{ id: string; name: string }>;
  sites: ReadonlyArray<{ id: string; name: string }>;
  currencies: readonly string[];
  save: (prev: ActionState, form: FormData) => Promise<ActionState>;
}) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState(start.kind);
  const [valueKind, setValueKind] = useState(start.valueKind);
  const [eventName, setEventName] = useState(start.eventName);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className={buttonClass({ variant: start.name ? "secondary" : "primary", size: inRow ? "sm" : "default" })}>{trigger}</DialogTrigger>
      <DialogContent>
        <ActionForm action={save} className="growth-stack" onSuccess={(state) => {
            toast(state.notice ?? "Goal saved.", { tone: "success" });
            setOpen(false);
          }}>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Goals count what visitors do that matters. Goal value is what you set or what your site reported, not won deals.</DialogDescription>
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="value_kind" value={valueKind} />
          <input type="hidden" name="event_name" value={eventName} />
          <Field label="Name" required>
            <Input name="name" defaultValue={start.name} maxLength={80} required />
          </Field>
          <RadioCards
            legend="When"
            value={kind}
            onValueChange={(v) => setKind(v as GoalStart["kind"])}
            orientation="horizontal"
            options={[
              { value: "event", label: "An action happens", description: "A press on the site, or SiteSignup.event" },
              { value: "page", label: "A page is viewed", description: "A path; * at its end matches anything after it" },
              { value: "signup", label: "A sign-up is made", description: "On any of your forms, or one" },
            ]}
          />
          {kind === "event" ? (
            <>
              <Field label="Action" required>
                <Combobox value={eventName} onValueChange={setEventName} allowCustom options={events.map((e) => ({ value: e, label: e }))} emptyText="No action seen yet: type its name." />
              </Field>
              <Field label="And its property" hint="Optional: a key and the value it must carry, such as aisle and narrow.">
                <span className="growth-actions">
                  <Input name="prop_key" defaultValue={start.propKey} placeholder="Key" maxLength={40} />
                  <Input name="prop_value" defaultValue={start.propValue} placeholder="Value" maxLength={100} />
                </span>
              </Field>
            </>
          ) : kind === "page" ? (
            <Field label="Path" required hint="Such as /price-book, or /racking/* for every page under it.">
              <Input name="path" defaultValue={start.path} maxLength={300} required />
            </Field>
          ) : (
            <Field label="Form">
              <Select name="form_id" defaultValue={start.formId}>
                <option value="">Any form</option>
                {forms.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <RadioCards
            legend="Worth"
            value={valueKind}
            onValueChange={(v) => setValueKind(v as GoalStart["valueKind"])}
            orientation="horizontal"
            options={[
              { value: "none", label: "Nothing" },
              { value: "fixed", label: "A fixed amount" },
              ...(kind === "event" ? [{ value: "event", label: "The value the action carries" }] : []),
            ]}
          />
          {valueKind === "fixed" ? (
            <span className="growth-actions">
              <Field label="Amount">
                <NumberInput name="value" defaultValue={start.value === null ? undefined : String(start.value)} min={0} step={0.01} />
              </Field>
              <Field label="Currency">
                <Select name="currency" defaultValue={start.currency}>
                  {currencies.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
              </Field>
            </span>
          ) : null}
          <Field label="Site">
            <Select name="site_id" defaultValue={start.siteId}>
              <option value="">Every site</option>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
          <DialogFooter>
            <DialogClose className={buttonClass()}>Cancel</DialogClose>
            <Button type="submit" variant="primary">
              Save
            </Button>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
