"use client";

import { SubmitButton } from "@brand/react/ActionForm";
import { ColourPicker } from "@brand/react/ColourPicker";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@brand/react/Dialog";
import { FormActions } from "@brand/react/FormLayout";
import { Field, Input, Select, Textarea, buttonClass } from "@brand/react/controls";
import { Icon } from "@brand/react/icons";
import { POSTAL_ADDRESS_LINES, POSTAL_ADDRESS_MAX } from "@codefox/shared/contracts/workspace-profile.ts";
import { useMemo, useState } from "react";
import { saveBrandAction } from "@/app/(console)/actions";
import { ActionForm, savedThenClose } from "@/components/action-form";
import { BrandLogoField } from "@/components/brand-logo-field";

export function EditBrand({
  orgId,
  logo,
  logoMaxBytes,
  accent,
  paper,
  supportEmail,
  postalAddress,
}: {
  orgId: string;
  logo: string | null;
  logoMaxBytes: number;
  accent: string | null;
  paper: string | null;
  supportEmail: string | null;
  postalAddress: string | null;
}) {
  const [open, setOpen] = useState(false);
  const save = useMemo(() => savedThenClose(saveBrandAction, () => setOpen(false), "Brand saved."), []);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className={buttonClass({ variant: "secondary", size: "sm" })}>
        <Icon name="pencil" />
        Edit brand
      </DialogTrigger>
      <DialogContent closeLabel="Close">
        <DialogTitle>Edit the brand</DialogTitle>
        <DialogDescription>A product wears these wherever it has no brand of its own.</DialogDescription>
        <ActionForm action={save} submitLabel="Save brand" hideSubmit className="admin-settings-form mt-4">
          <input type="hidden" name="orgId" value={orgId} />
          <Field label="Logo" hint="PNG, JPEG or WebP, up to 256 KB. Shown in emails and on documents.">
            <BrandLogoField key={logo ?? "none"} current={logo} maxSize={logoMaxBytes} />
          </Field>
          <div className="admin-two-columns">
            <ColourPicker name="accent" label="Brand colour" swatches={[]} native defaultValue={accent ?? ""} placeholder="Each product's own" />
            <Field label="Paper size for documents">
              <Select name="paper" defaultValue={paper ?? ""} search={false}>
                <option value="">Each product&rsquo;s own</option>
                <option value="A4">A4</option>
                <option value="Letter">Letter</option>
              </Select>
            </Field>
          </div>
          <Field label="Support address" hint="Where readers of your documents can reach you.">
            <Input name="supportEmail" type="email" maxLength={254} defaultValue={supportEmail ?? ""} placeholder="help@example.com" autoComplete="off" />
          </Field>
          <Field label="Postal address" hint={`Printed in the footer of marketing emails. Up to ${POSTAL_ADDRESS_LINES} lines.`}>
            <Textarea name="postalAddress" rows={4} maxLength={POSTAL_ADDRESS_MAX} defaultValue={postalAddress ?? ""} autoComplete="off" />
          </Field>
          <FormActions className="admin-settings-actions">
            <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">Save brand</SubmitButton>
          </FormActions>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
