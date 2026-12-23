"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { RadioCards } from "@/packages/brand/react/Choice";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import "@/components/blog/blog.css";

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** A ready studio draft of a blog post, made for the viewer, as New post offers it. */
export interface StudioPostDraft {
  id: string;
  /** Its headline (the draft's name while it has none). */
  name: string;
  /** Its standfirst. */
  line: string;
}

/**
 * New post: a headline, if there is one yet, then the editor. When the studio has blog post drafts ready for this
 * person, they are offered under it to start from (the studio's seam, DESIGN 4.10): the chosen one becomes a draft post.
 */
export function NewPost({ action, label = "New post", primary = true, drafts = [], fromDraft, openNow = false }: { action: Action; label?: string; primary?: boolean; drafts?: readonly StudioPostDraft[]; fromDraft?: Action; /** Open as the page opens: "New" was already pressed, in a campaign. */ openNow?: boolean }) {
  const [open, setOpen] = useState(openNow);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button type="button" variant={primary ? "primary" : "secondary"} onClick={() => setOpen(true)}>
        <Icon name="plus" />
        {label}
      </Button>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>New post</DialogTitle>
        <DialogDescription>It starts as a draft only your team sees. Write it, choose its categories, then publish it or schedule it.</DialogDescription>
        <div className="growth-dialog-body">
          <ActionForm
            action={action}
            messageAt="start"
            className="growth-blog-new"
            footer={
              <FormActions>
                <Button type="button" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Making it…">
                  Start writing
                </SubmitButton>
              </FormActions>
            }
          >
            <Field label="Headline" optional hint="What the post is called everywhere: in the blog, in search results and when it is shared. You can write it in the editor too.">
              <Input name="headline" maxLength={140} placeholder="How to plan a narrow-aisle layout" data-autofocus="" />
            </Field>
          </ActionForm>
          {drafts.length && fromDraft ? (
            <ActionForm
              action={fromDraft}
              messageAt="start"
              className="growth-blog-new"
              footer={
                <FormActions>
                  <SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Making it…">
                    Start from this draft
                  </SubmitButton>
                </FormActions>
              }
            >
              <RadioCards
                name="draft_id"
                legend="Start from a studio draft"
                hint="Drafted for you in the studio. It becomes a draft post; nothing is published."
                defaultValue={drafts[0]!.id}
                options={drafts.map((d) => ({ value: d.id, label: d.name, description: d.line || undefined }))}
              />
            </ActionForm>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
