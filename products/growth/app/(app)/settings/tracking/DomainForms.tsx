"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { RadioGroup } from "@/packages/brand/react/Choice";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast } from "@/packages/brand/react/Toaster";
import "@/components/pages/pages.css";

type FormAction = (prev: ActionState, form: FormData) => Promise<ActionState>;

export function AddPageDomain({
  action,
  primary,
  rule,
  example,
  serves,
}: {
  action: FormAction;
  primary: boolean;
  rule: string;
  example: string;
  serves: readonly { value: string; label: string; description: string }[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant={primary ? "primary" : "secondary"}
        onClick={() => setOpen(true)}
      >
        <Icon name="plus" /> Add an address
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="md" closeLabel="Close">
          <DialogTitle>Add a web address</DialogTitle>
          <DialogDescription className="growth-dialog-desc">
            It is checked as soon as you add it, and you are shown the one DNS
            record to make.
          </DialogDescription>
          <ActionForm
            action={action}
            closeDialogOnSuccess
            onSuccess={(state) =>
              toast(state.notice ?? "Added", { tone: "success" })
            }
            footer={
              <FormActions>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setOpen(false)}
                >
                  Cancel
                </Button>
                <SubmitButton
                  className={buttonClass({ variant: "primary" })}
                  pendingLabel="Adding…"
                >
                  Add and check
                </SubmitButton>
              </FormActions>
            }
          >
            <div className="growth-stack">
              <Field label="Address" hint={rule} required>
                <Input
                  name="host"
                  required
                  maxLength={253}
                  placeholder={example}
                  autoComplete="off"
                  spellCheck={false}
                  inputMode="url"
                />
              </Field>
              <RadioGroup legend="What it is for" name="serves" defaultValue="pages" options={serves} />
            </div>
          </ActionForm>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Remove is refused, naming the pages, while any are on it. */
export function PageDomainActions({
  host,
  check,
  remove,
}: {
  host: string;
  check: FormAction;
  remove: () => Promise<{ error?: string }>;
}) {
  return (
    <div className="growth-actions">
      <ActionForm
        action={check}
        onSuccess={(state) =>
          toast(state.notice ?? "Checked", { tone: "success" })
        }
        onError={(state) =>
          toast(state.error ?? "Not checked", { tone: "danger" })
        }
        renderMessage={() => null}
      >
        <SubmitButton
          className={buttonClass({ variant: "secondary", size: "sm" })}
          pendingLabel="Checking…"
        >
          <Icon name="refresh-cw" /> Check now
        </SubmitButton>
      </ActionForm>
      <RowActions
        label={`Actions for ${host}`}
        actions={[
          {
            label: "Remove",
            icon: <Icon name="trash-2" />,
            tone: "danger",
            confirm: {
              title: `Remove ${host}?`,
              message:
                "Pages and short links can no longer use it. A page on it, or a live link shown on it, must be moved first.",
              confirmLabel: "Remove",
            },
            run: remove,
            done: `${host} removed`,
          },
        ]}
      />
    </div>
  );
}

export function FrontDoor({
  host,
  action,
  current,
  links,
  line,
  none,
}: {
  host: string;
  action: FormAction;
  current: string;
  links: readonly { id: string; label: string }[];
  line: string;
  none: string;
}) {
  return (
    <ActionForm action={action} onSuccess={(state) => toast(state.notice ?? "Saved", { tone: "success" })}>
      <Field label={`Front door of ${host}`} hint={line}>
        <div className="growth-front-door">
          <Select name="linkId" defaultValue={current}>
            <option value="">{none}</option>
            {links.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </Select>
          <SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Saving…">
            Save
          </SubmitButton>
        </div>
      </Field>
    </ActionForm>
  );
}
