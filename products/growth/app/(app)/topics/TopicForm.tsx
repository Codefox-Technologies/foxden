"use client";

import { useState } from "react";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { RadioCards } from "@/packages/brand/react/Choice";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast } from "@/packages/brand/react/Toaster";
import type { TopicState } from "./actions";
import { HEAD } from "@/lib/brand/head";

export interface RuleChoice {
  value: string;
  label: string;
  sentence: string;
}

/** Who a mail on the topic reaches is a choice for a person who can manage Growth. */
export function TopicDialog({
  mode,
  topic,
  rules,
  canChooseRule,
  action,
  open,
  onOpenChange,
}: {
  mode: "add" | "edit";
  topic?: { name: string; description: string | null; rule: string };
  rules: RuleChoice[];
  canChooseRule: boolean;
  action: (prev: TopicState, form: FormData) => Promise<TopicState>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>{mode === "add" ? "Add a topic" : `Edit ${topic?.name ?? "the topic"}`}</DialogTitle>
        <DialogDescription className="growth-dialog-desc">What a contact can subscribe to, such as your newsletter.</DialogDescription>
        <ActionForm
          action={action}
          closeDialogOnSuccess
          onSuccess={(state) => toast(state.notice ?? "Saved", { tone: "success" })}
          footer={
            <FormActions>
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">
                {mode === "add" ? "Add the topic" : "Save"}
              </SubmitButton>
            </FormActions>
          }
        >
          <div className="growth-stack">
            <Field label="Name" required>
              <Input name="name" required maxLength={80} defaultValue={topic?.name ?? ""} />
            </Field>
            <Field label="What it is about" hint="Shown to the people who manage your audience.">
              <Textarea name="description" rows={2} maxLength={300} defaultValue={topic?.description ?? ""} />
            </Field>
            <RadioCards
              legend="Who a mail on it reaches"
              name="rule"
              defaultValue={topic?.rule ?? "subscribed"}
              readOnly={!canChooseRule}
              hint={canChooseRule ? undefined : `Only a person who can manage ${HEAD.place} chooses this. A new topic starts on the first.`}
              options={rules.map((r) => ({ value: r.value, label: r.label, description: r.sentence }))}
            />
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

export function AddTopic(props: { rules: RuleChoice[]; canChooseRule: boolean; action: (prev: TopicState, form: FormData) => Promise<TopicState> }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}>
        <Icon name="plus" /> Add a topic
      </Button>
      <TopicDialog mode="add" open={open} onOpenChange={setOpen} {...props} />
    </>
  );
}

export function TopicRowActions({
  topic,
  rules,
  canManage,
  edit,
  archive,
}: {
  topic: { name: string; description: string | null; rule: string };
  rules: RuleChoice[];
  canManage: boolean;
  edit: (prev: TopicState, form: FormData) => Promise<TopicState>;
  archive: () => Promise<{ error?: string }>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <RowActions
        label={`Actions for ${topic.name}`}
        actions={[
          { label: "Edit", icon: <Icon name="pencil-line" />, run: () => setOpen(true) },
          {
            label: "Archive",
            icon: <Icon name="archive" />,
            tone: "danger",
            hidden: !canManage,
            confirm: {
              title: `Archive ${topic.name}?`,
              message: "Nobody can subscribe to it or leave it any more, and nothing is mailed on it. Its subscribers and their consent history are kept.",
              confirmLabel: "Archive",
            },
            run: archive,
            done: `${topic.name} archived`,
          },
        ]}
      />
      <TopicDialog mode="edit" topic={topic} rules={rules} canChooseRule={canManage} action={edit} open={open} onOpenChange={setOpen} />
    </>
  );
}

export function ArchivedTopicActions({ name, restore }: { name: string; restore: () => Promise<{ error?: string }> }) {
  return (
    <RowActions
      label={`Actions for ${name}`}
      actions={[{ label: "Restore", icon: <Icon name="archive-restore" />, run: restore, done: `${name} is back` }]}
    />
  );
}
