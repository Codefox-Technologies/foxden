"use client";

import { useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, answerOf, useHeld } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import { Switch } from "@/packages/brand/react/Choice";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { NumberInput } from "@/packages/brand/react/inputs";
import { List, ListItem } from "@/packages/brand/react/List";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { toast } from "@/packages/brand/react/Toaster";
import type { AnswerBy } from "@/lib/db/schema/listening";
import { ANSWER_BY_WORDS, durationWords, KEEP_DAYS, keepWords, SETTINGS_COPY } from "@/lib/listening/words";
import { OneOf } from "./OneOf";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

const REPLY_LINES = [15, 30, 60, 120, 240, 480, 720, 1440];
const BREACHES = [60, 120, 240, 480, 720, 1440, 2880, 4320, 10080];
/** The stored duration is offered too, even when a tool set another. */
const durations = (offered: number[], now: number) => [...new Set([...offered, now])].sort((a, b) => a - b).map((m) => ({ value: String(m), label: durationWords(m) }));

function SectionForm({ save, children, submit }: { save: Run; children: ReactNode; submit: string }) {
  const router = useRouter();
  return (
    <ActionForm
      action={save}
      onSuccess={(state) => {
        toast(state.notice ?? "Saved.", { tone: "success" });
        router.refresh();
      }}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Saving…">
            {submit}
          </SubmitButton>
        </FormActions>
      }
    >
      <div className="growth-stack">{children}</div>
    </ActionForm>
  );
}

export function WatchLimitsForm({ items, words, save }: { items: number; words: number; save: Run }) {
  return (
    <SectionForm save={save} submit="Save watch limits">
      <Field label="Active items" required>
        <NumberInput name="watch_items_limit" min={1} max={2147483647} step={1} required defaultValue={String(items)} />
      </Field>
      <Field label="Words across active items" required>
        <NumberInput name="watch_words_limit" min={1} max={2147483647} step={1} required defaultValue={String(words)} />
      </Field>
    </SectionForm>
  );
}

export function KeepingForm({ keepDays, exportLeaveOutWho, authorsNameOnly, save }: { keepDays: number; exportLeaveOutWho: boolean; authorsNameOnly: boolean; save: Run }) {
  return (
    <SectionForm save={save} submit="Save">
      <Field label={SETTINGS_COPY.keepLabel} hint={SETTINGS_COPY.keepHint}>
        <Select name="keep_days" defaultValue={String(keepDays)} search={false}>
          {KEEP_DAYS.map((d) => (
            <option key={d} value={d}>
              {keepWords(d)}
            </option>
          ))}
        </Select>
      </Field>
      <input type="hidden" name="export_leave_out_who_shown" value="1" />
      <Switch name="export_leave_out_who" defaultChecked={exportLeaveOutWho} label={SETTINGS_COPY.exportSwitch} description={SETTINGS_COPY.exportHint} />
      <input type="hidden" name="authors_name_only_shown" value="1" />
      <Switch name="authors_name_only" defaultChecked={authorsNameOnly} label={SETTINGS_COPY.nameOnlySwitch} description={SETTINGS_COPY.nameOnlyHint} />
    </SectionForm>
  );
}

export function AnsweringForm({ answerBy, replyLineMinutes, breachMinutes, save }: { answerBy: AnswerBy; replyLineMinutes: number; breachMinutes: number; save: Run }) {
  return (
    <SectionForm save={save} submit="Save">
      <OneOf label={SETTINGS_COPY.answerBy} name="answer_by" defaultValue={answerBy} options={(Object.keys(ANSWER_BY_WORDS) as AnswerBy[]).map((v) => ({ value: v, label: ANSWER_BY_WORDS[v] }))} />
      <Field label={SETTINGS_COPY.replyLine} hint={SETTINGS_COPY.replyLineHint}>
        <Select name="reply_line_minutes" defaultValue={String(replyLineMinutes)} search={false}>
          {durations(REPLY_LINES, replyLineMinutes).map((d) => (
            <option key={d.value} value={d.value}>
              {d.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={SETTINGS_COPY.breach} hint={SETTINGS_COPY.breachHint}>
        <Select name="breach_minutes" defaultValue={String(breachMinutes)} search={false}>
          {durations(BREACHES, breachMinutes).map((d) => (
            <option key={d.value} value={d.value}>
              {d.label}
            </option>
          ))}
        </Select>
      </Field>
    </SectionForm>
  );
}

export function ForgottenList({ authors, remove }: { authors: Array<{ authorKey: string; shownAs: string; forgottenBy: string | null; forgottenAt: string }>; remove: (key: string) => Promise<ActionState> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const held = useHeld(pending);
  if (!authors.length) return <p className="growth-muted">{SETTINGS_COPY.forgottenNone}</p>;
  return (
    <List label={SETTINGS_COPY.forgottenTitle}>
      {authors.map((a) => (
        <ListItem
          key={a.authorKey}
          title={a.shownAs}
          sub={
            <span>
              Forgotten <LocalTime at={a.forgottenAt} format="relative" />
              {a.forgottenBy ? ` by ${a.forgottenBy}` : ""}
            </span>
          }
          trail={
            <Button
              size="sm"
              variant="ghost"
              {...held(a.authorKey, () =>
                start(async () => {
                  const done = await answerOf(remove(a.authorKey));
                  toast(done.error ?? done.notice ?? "Done.", { tone: done.error ? "danger" : "success" });
                  router.refresh();
                })
              )}
            >
              {SETTINGS_COPY.forgottenRemove}
            </Button>
          }
        />
      ))}
    </List>
  );
}
