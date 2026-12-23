"use client";

import { useRouter } from "next/navigation";
import { useState, type RefObject } from "react";
import { ROLE_COPY } from "@codefox/shared/access/copy.ts";
import { MEMBERSHIP_COPY } from "@codefox/shared/access/copy.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { Field } from "@/packages/brand/react/Form";
import { FormActions, FormGrid } from "@/packages/brand/react/FormLayout";
import { CopyRow } from "@/packages/brand/react/Frame";
import { Input } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import type { InviteState } from "./actions";

/** The link is shown once. */
type Invite = (prev: InviteState, form: FormData) => Promise<InviteState>;

export function InviteDialog({ action, note }: { action: Invite; note: string }) {
  const [open, setOpen] = useState(false);
  // Each opening starts from an empty form, not the last link.
  const [round, setRound] = useState(0);
  const router = useRouter();
  return (
    <>
      <Button
        variant="primary"
        onClick={() => {
          setRound((n) => n + 1);
          setOpen(true);
        }}
      >
        <Icon name="plus" /> Invite someone
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="md" closeLabel="Close">
          <DialogTitle>Invite someone</DialogTitle>
          <DialogDescription className="growth-dialog-desc">{note}</DialogDescription>
          <InviteForm key={round} action={action} onMade={() => router.refresh()} />
        </DialogContent>
      </Dialog>
    </>
  );
}

export function InviteForm({ action, onMade }: { action: Invite; onMade?: () => void }) {
  const [made, setMade] = useState<{ link: string; email: string; notice: string } | null>(null);
  return (
    <>
      <ActionForm
        action={action}
        messageAt="end"
        renderMessage={(m) =>
          m.tone === "error" ? (
            <Alert ref={m.ref as RefObject<HTMLDivElement>} tone="danger" live="assertive">
              {m.text}
            </Alert>
          ) : null
        }
        onSuccess={(state) => {
          setMade(state.link && state.email ? { link: state.link, email: state.email, notice: state.notice ?? "" } : null);
          onMade?.();
        }}
        footer={
          <FormActions>
            <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Making the link…">
              Make an invitation link
            </SubmitButton>
          </FormActions>
        }
      >
        <FormGrid columns={2}>
          <Field label={MEMBERSHIP_COPY.inviteEmailLabel} required>
            <Input name="email" type="email" autoComplete="off" spellCheck={false} required />
          </Field>
          <Field label={MEMBERSHIP_COPY.inviteRoleLabel}>
            <Select name="role" defaultValue="member">
              <option value="member">{ROLE_COPY.member.label}</option>
              <option value="admin">{ROLE_COPY.admin.label}</option>
            </Select>
          </Field>
        </FormGrid>
      </ActionForm>
      {made && (
        <div className="growth-stack">
          <Alert tone="success" title={`Invitation made for ${made.email}`}>
            {made.notice}
          </Alert>
          <CopyRow label={`Invitation link for ${made.email}`} value={made.link} hint="It works once, for a week. Anyone with the link can use it, so send it only to them." />
        </div>
      )}
    </>
  );
}
