"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { CodeBlock } from "@/packages/brand/react/CodeBlock";
import { Button } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { FormSection } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Steps } from "@/packages/brand/react/Navigation";
import { AddServiceForm } from "./ServiceForm";
import { HEAD } from "@/lib/brand/head";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

const NEEDS: Readonly<Record<"postmark" | "smtp", string>> = {
  postmark:
    "A Postmark server with a Broadcasts message stream for marketing mail, and that server's API token. Postmark keeps marketing mail off its transactional stream.",
  smtp: `The mail server's host, its port, and a user and password it signs in with. ${HEAD.name} sends over TLS or STARTTLS only, never in clear.`,
};

export function AddService({ action, practiceOffered, sesSteps, sesPolicy, about }: { action: Run; practiceOffered: boolean; sesSteps: Array<{ title: string; description: string }>; sesPolicy: string; about: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}>
        <Icon name="plus" /> Add a mail service
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="lg" closeLabel="Close">
          <DialogTitle>Add a mail service</DialogTitle>
          <DialogDescription className="growth-dialog-desc">{about}</DialogDescription>
          <AddServiceForm
            action={action}
            practiceOffered={practiceOffered}
            onCancel={() => setOpen(false)}
            guide={(kind) =>
              kind === "ses" ? (
                <FormSection stacked title="What to set up in AWS" description={`Four things, once. ${HEAD.name} never asks for your account's root key.`}>
                  <Steps orientation="vertical" items={sesSteps.map((s) => ({ label: s.title, description: s.description, status: "upcoming" as const }))} />
                  <CodeBlock code={sesPolicy} language="JSON" label="The access policy to give the key" />
                </FormSection>
              ) : (
                <p className="growth-muted">{NEEDS[kind]}</p>
              )
            }
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
