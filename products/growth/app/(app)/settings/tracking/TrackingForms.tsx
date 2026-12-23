"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { RadioCards, Switch } from "@/packages/brand/react/Choice";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { InlineEdit } from "@/packages/brand/react/InlineEdit";
import { Input } from "@/packages/brand/react/inputs";
import { RowActions } from "@/packages/brand/react/RowActions";
import { TagInput } from "@/packages/brand/react/TagInput";
import { toast } from "@/packages/brand/react/Toaster";

type FormAction = (prev: ActionState, form: FormData) => Promise<ActionState>;
type InputAction = (input: Record<string, unknown>) => Promise<ActionState>;
const MODES = [
  { value: "count", label: "Count", description: "Pages opened and where visits came from. Nothing stored on the visitor's device." },
  { value: "remember", label: "Count and remember", description: "As Count, and a cookie (from the first page where visitors are told, after a yes where they are asked), so their visits join their record once they are known." },
];

const ASK_OR_TELL = [
  { value: "ask", label: "Ask first" },
  { value: "tell", label: "Tell, and let them say no" },
];

export function RegionRule({
  name,
  label,
  value,
  save,
  readOnly,
  options = ASK_OR_TELL,
}: {
  name: string;
  label: string;
  value: string;
  save: InputAction;
  readOnly: boolean;
  options?: Array<{ value: string; label: string }>;
}) {
  const [pending, start] = useTransition();
  const [current, setCurrent] = useState(value);
  if (readOnly) return null;
  return (
    <Segmented
      label={label}
      value={current}
      options={options}
      onValueChange={(next) => {
        if (pending) return;
        const was = current;
        setCurrent(next);
        start(async () => {
          const done = await answerOf(save({ [name]: next }));
          if (done.error) {
            setCurrent(was);
            toast(done.error, { tone: "danger" });
          } else toast(done.notice ?? "Saved", { tone: "success" });
        });
      }}
    />
  );
}

/** Empty brings back Growth's default. */
export function CardWord({ field, label, value, max, kind, save }: { field: string; label: string; value: string; max: number; kind: "text" | "textarea"; save: InputAction }) {
  const router = useRouter();
  return (
    <InlineEdit
      label={label}
      kind={kind}
      defaultValue={value}
      validate={(v) => (v.length > max ? `At most ${max} characters.` : null)}
      onSave={async (v) => {
        const done = await answerOf(save(field === "privacy_url" ? { privacy_url: v } : field === "known_line" ? { known_line: v } : { words: { [field]: v } }));
        if (done.error) return { error: done.error };
        router.refresh();
      }}
    />
  );
}

export function RuleSwitch({ name, label, description, checked, save, readOnly }: { name: string; label: string; description?: string; checked: boolean; save: InputAction; readOnly: boolean }) {
  const [on, setOn] = useState(checked);
  const [pending, start] = useTransition();
  return (
    <Switch
      label={label}
      description={description}
      checked={on}
      disabled={readOnly}
      readOnly={pending}
      onCheckedChange={(next) => {
        setOn(next);
        start(async () => {
          const done = await answerOf(save({ [name]: next }));
          if (done.error) {
            setOn(!next);
            toast(done.error, { tone: "danger" });
          } else toast(done.notice ?? "Saved", { tone: "success" });
        });
      }}
    />
  );
}

export function SiteForm({ action, hosts, cookieDomain, mode, readOnly }: { action: FormAction; hosts: string[]; cookieDomain: string | null; mode: string; readOnly: boolean }) {
  return (
    <ActionForm
      action={action}
      onSuccess={(s) => toast(s.notice ?? "Saved", { tone: "success" })}
      footer={
        readOnly ? null : (
          <FormActions>
            <SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Saving…">
              Save
            </SubmitButton>
          </FormActions>
        )
      }
    >
      <div className="growth-stack growth-field-column">
      <Field label="Addresses" hint="Each host name alone. Counts from any other address are dropped.">
        <TagInput name="hosts" defaultValue={hosts} max={10} />
      </Field>
      <Field label="Cookie domain" hint="The domain every address ends in, for the remember cookie. Left empty, it is worked out from the addresses.">
        <Input name="cookie_domain" defaultValue={cookieDomain ?? ""} maxLength={253} autoComplete="off" spellCheck={false} readOnly={readOnly} />
      </Field>
      <RadioCards legend="Mode" name="mode" defaultValue={mode} readOnly={readOnly} options={[{ value: "off", label: "Off", description: "Nothing runs on the site; nothing new is kept." }, ...MODES]} />
      </div>
    </ActionForm>
  );
}

/** Switch off is never held, and asked first: it stops counting at once. */
export function SiteActions({ name, live, turnOff, archive }: { name: string; live: boolean; turnOff: () => Promise<{ error?: string }>; archive: () => Promise<{ error?: string }> }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const confirm = useConfirm();
  return (
    <div className="growth-actions">
      {live ? (
        <Button
          variant="secondary"
          loading={pending}
          loadingLabel="Switching off…"
          onClick={async () => {
            const ok = await confirm({ title: `Switch off ${name}?`, message: "It stops counting visits at once. What it counted is kept, and you can switch it on again from its mode.", confirmLabel: "Switch off" });
            if (!ok) return;
            start(async () => {
              const done = await answerOf(turnOff());
              if (done.error) toast(done.error, { tone: "danger" });
              else {
                toast(`${name} is switched off.`, { tone: "success" });
                router.refresh();
              }
            });
          }}
        >
          <Icon name="pause" /> Switch off
        </Button>
      ) : null}
      <RowActions
        label={`Actions for ${name}`}
        actions={[
          {
            label: "Archive",
            icon: <Icon name="archive" />,
            tone: "danger",
            confirm: { title: `Archive ${name}?`, message: "It stops counting at once. Its counts are kept.", confirmLabel: "Archive" },
            run: async () => {
              const done = await answerOf(archive());
              if (!done.error) router.push("/settings/tracking");
              return done;
            },
            done: `${name} archived`,
          },
        ]}
      />
    </div>
  );
}

/** An address seen sending events: an ask through a tool, at once from here. */
export function AddHost({ host, hosts, action }: { host: string; hosts: string[]; action: FormAction }) {
  return (
    <ActionForm action={action} onSuccess={() => toast(`${host} added`, { tone: "success" })} onError={(s) => toast(s.error ?? "Not added", { tone: "danger" })} renderMessage={() => null}>
      {[...hosts, host].map((h) => (
        <input key={h} type="hidden" name="hosts" value={h} />
      ))}
      <SubmitButton className={buttonClass({ variant: "secondary", size: "sm" })} pendingLabel="Adding…">
        Add it
      </SubmitButton>
    </ActionForm>
  );
}
