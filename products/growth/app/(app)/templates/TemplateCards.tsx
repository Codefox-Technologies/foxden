"use client";

import "@/components/campaigns/emails.css";
import { useState } from "react";
import NextLink from "next/link";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast } from "@/packages/brand/react/Toaster";
import { archiveTemplateAction, duplicateTemplateAction, renameTemplateAction } from "./actions";

export interface TemplateCard {
  id: string;
  name: string;
  description: string;
  updatedAt: string;
  html: string;
}

export function TemplateCards({ templates, archived }: { templates: readonly TemplateCard[]; archived: boolean }) {
  const [renaming, setRenaming] = useState<TemplateCard | null>(null);
  return (
    <>
      <ul className="growth-template-grid growth-email-cards" aria-label={archived ? "Archived templates" : "Templates"}>
        {templates.map((t) => (
          <li key={t.id} className="fx-card growth-template-card">
            <NextLink href={`/templates/${t.id}`} className="growth-template-open" aria-label={`Open ${t.name}`} tabIndex={-1}>
              <PreviewFrame html={t.html} title={`${t.name}, as a reader would see it`} scale={0.42} height={220} className="growth-template-thumb" />
            </NextLink>
            <div className="growth-template-words">
              <div className="growth-template-head">
                <NextLink href={`/templates/${t.id}`} className="growth-template-name">
                  {t.name}
                </NextLink>
                <RowActions
                  label={`Actions for ${t.name}`}
                  actions={[
                    { label: archived ? "Open" : "Edit", icon: <Icon name="pen-line" />, href: `/templates/${t.id}` },
                    { label: "Duplicate", icon: <Icon name="copy" />, run: () => duplicateTemplateAction(t.id), done: "Duplicated. This is the copy." },
                    { label: "Rename", icon: <Icon name="type" />, run: () => setRenaming(t), hidden: archived },
                    { label: "Archive", icon: <Icon name="archive" />, run: () => archiveTemplateAction(t.id), done: `${t.name} is archived.`, tone: "danger", confirm: { title: `Archive ${t.name}?`, message: "It leaves this page and stays readable under Archived, where you can duplicate it.", confirmLabel: "Archive" }, hidden: archived },
                  ]}
                />
              </div>
              {t.description ? <span className="growth-muted growth-template-line">{t.description}</span> : null}
              <span className="growth-muted">
                Changed <LocalTime at={t.updatedAt} format="relative" />
              </span>
            </div>
          </li>
        ))}
      </ul>
      <Dialog open={renaming !== null} onOpenChange={(open) => !open && setRenaming(null)}>
        <DialogContent size="sm" closeLabel="Close">
          <DialogTitle>Rename the template</DialogTitle>
          {renaming ? (
            <ActionForm
              action={renameTemplateAction.bind(null, renaming.id)}
              onSuccess={(state) => {
                toast(state.notice ?? "Saved.", { tone: "success" });
                setRenaming(null);
              }}
              footer={
                <FormActions>
                  <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">
                    Save
                  </SubmitButton>
                </FormActions>
              }
            >
              <Field label="Name" required>
                <Input name="name" defaultValue={renaming.name} maxLength={120} data-autofocus="" />
              </Field>
              <Field label="Description" optional>
                <Textarea name="description" defaultValue={renaming.description} maxLength={300} rows={2} />
              </Field>
            </ActionForm>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
