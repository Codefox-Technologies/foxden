"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { Segmented } from "@/packages/brand/react/Filter";
import { PagePress, type PagePressProps } from "@/components/studio/press/PagePress";
import "@/components/pages/pages.css";

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;
export interface PageStarterCard {
  id: string;
  name: string;
  description: string;
  /** The starter rendered as a visitor would get it, or null for the blank page. */
  html: string | null;
}

/**
 * New page: a name, then the starter to begin from, each a card with its own small preview and one button that makes
 * the page and opens it in the editor.
 */
export function NewPage({ action, starters, label = "New page", primary = true, studio, openNow = false }: { action: Action; starters: readonly PageStarterCard[]; label?: string; primary?: boolean; /** Studio-2: the third way, while the studio would draft. */ studio?: PagePressProps; /** Open as the page opens: "New" was already pressed, in a campaign. */ openNow?: boolean }) {
  const [open, setOpen] = useState(openNow);
  const [way, setWay] = useState<"starter" | "studio">("starter");
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button type="button" variant={primary ? "primary" : "secondary"} onClick={() => setOpen(true)}>
        <Icon name="plus" />
        {label}
      </Button>
      <DialogContent size="xl" closeLabel="Close">
        <DialogTitle>New page</DialogTitle>
        <DialogDescription>
          {way === "studio" ? "Say what the page is for, and the studio drafts it for you to read first." : "Name it, then start from one of these. Everything on it is yours to change; the words in square brackets are where your own go."}
        </DialogDescription>
        <div className="growth-dialog-body growth-stack">
          {studio ? (
            <div>
              <Segmented
                label="Start from"
                value={way}
                onValueChange={(v) => setWay(v as "starter" | "studio")}
                options={[
                  { value: "starter", label: "A starter" },
                  { value: "studio", label: "Draft with the studio" },
                ]}
              />
            </div>
          ) : null}
          {studio && way === "studio" ? <PagePress {...studio} /> : (
          <ActionForm action={action} messageAt="start" className="growth-page-new">
            <Field label="Name" optional hint="Yours to find it by. Without one, it takes the starter's.">
              <Input name="name" maxLength={120} placeholder="Spring open day" data-autofocus="" />
            </Field>
            <ul className="growth-template-grid" aria-label="Start from">
              {starters.map((s) => (
                <li key={s.id} className="fx-card growth-template-card">
                  {s.html ? (
                    <PreviewFrame html={s.html} title={`${s.name}, as a visitor would see it`} scale={0.32} height={200} className="growth-template-thumb" />
                  ) : (
                    <div className="growth-template-blank" aria-hidden="true">
                      <Icon name="file-plus" />
                    </div>
                  )}
                  <div className="growth-template-words">
                    <strong>{s.name}</strong>
                    <span className="growth-muted">{s.description}</span>
                  </div>
                  <Button type="submit" name="starter" value={s.id} size="sm">
                    {s.id === "blank" ? "Start blank" : "Use this starter"}
                  </Button>
                </li>
              ))}
            </ul>
          </ActionForm>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
