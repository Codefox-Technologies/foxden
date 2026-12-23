"use client";

import "@/components/campaigns/emails.css";
import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogTitle } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;
export interface StarterCard {
  id: string;
  name: string;
  description: string;
  html: string;
}

export function StarterGallery({ action, starters }: { action: Action; starters: readonly StarterCard[] }) {
  return (
    <ActionForm action={action} messageAt="start">
      <ul className="growth-template-grid growth-starter-grid growth-email-cards" aria-label="Start from">
        <li className="fx-card growth-template-card growth-template-card-blank">
          <button type="submit" name="starter" value="blank" className="growth-template-pick" title="Nothing but its footer. Write it in the editor.">
            <span className="growth-template-blank" aria-hidden="true">
              <Icon name="plus" />
            </span>
            <span className="growth-template-words">
              <strong>Blank email</strong>
            </span>
          </button>
        </li>
        {starters.map((s) => (
          <li key={s.id} className="fx-card growth-template-card">
            <button type="submit" name="starter" value={s.id} className="growth-template-pick" title={s.description || undefined}>
              <PreviewFrame html={s.html} title={`${s.name}, as a reader would see it`} scale={0.42} height={220} className="growth-template-thumb" />
              <span className="growth-template-words">
                <strong>{s.name}</strong>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </ActionForm>
  );
}

export function NewTemplate({ action, starters }: { action: Action; starters: readonly StarterCard[] }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button type="button" variant="primary" onClick={() => setOpen(true)}>
        <Icon name="plus" />
        New template
      </Button>
      <DialogContent size="xl" closeLabel="Close">
        <DialogTitle>New template</DialogTitle>
        <div className="growth-dialog-body">
          <StarterGallery action={action} starters={starters} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
