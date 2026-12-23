"use client";

import { MoreAbout } from "@/components/shell/MoreAbout";
import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Checkbox, RadioCards } from "@/packages/brand/react/Choice";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast } from "@/packages/brand/react/Toaster";
import type { SiteKind } from "@/lib/db/schema";
import { GATING_WORDS, REVIEW_LIMITS, SITE_COPY } from "@/lib/feedback/words";

export interface SiteValues {
  kind: SiteKind;
  name: string;
  url: string;
  buttonLabel: string;
  prompt: string;
  agreement: string;
}

const KINDS: SiteKind[] = ["google", "trustpilot", "g2", "other", "own_page"];

/** The kind is chosen once. */
export function ReviewSiteDialog({
  mode,
  values,
  ownPageDefaults,
  ownPageTaken,
  action,
  primary = false,
  open: openFrom,
  onOpenChange,
}: {
  mode: "add" | "edit";
  values?: SiteValues;
  ownPageDefaults: { prompt: string; agreement: string };
  ownPageTaken: boolean;
  action: (prev: ActionState, form: FormData) => Promise<ActionState>;
  primary?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [ownOpen, setOwnOpen] = useState(false);
  const controlled = openFrom !== undefined;
  const open = controlled ? openFrom : ownOpen;
  const start: SiteValues = values ?? { kind: "google", name: SITE_COPY.google.name, url: "", buttonLabel: SITE_COPY.google.button, prompt: ownPageDefaults.prompt, agreement: ownPageDefaults.agreement };
  const [v, setV] = useState(start);
  const chooseKind = (kind: SiteKind) => setV((now) => ({ ...now, kind, name: SITE_COPY[kind].name || now.name, buttonLabel: SITE_COPY[kind].button }));
  const own = v.kind === "own_page";
  const setOpen = (next: boolean) => (controlled ? onOpenChange?.(next) : setOwnOpen(next));
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setV(start);
      }}
    >
      {controlled ? null : (
        <DialogTrigger className={buttonClass({ variant: primary ? "primary" : "secondary", size: mode === "edit" ? "sm" : undefined })}>
          {mode === "add" ? (
            <>
              <Icon name="plus" /> Add a site
            </>
          ) : (
            <>
              <Icon name="pencil-line" /> Edit
            </>
          )}
        </DialogTrigger>
      )}
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>{mode === "add" ? "Add a place to ask for reviews" : `Edit ${start.name}`}</DialogTitle>
        <DialogDescription className="growth-dialog-desc">A review request's button for this site opens its review page; your own page opens a page here, in your company's name.</DialogDescription>
        <ActionForm
          action={action}
          onSuccess={(state) => {
            setOpen(false);
            toast(state.notice ?? "Saved", { tone: "success" });
          }}
          footer={
            <FormActions>
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">
                {mode === "add" ? "Add the site" : "Save"}
              </SubmitButton>
            </FormActions>
          }
        >
          <div className="growth-stack">
            {mode === "add" ? (
              <RadioCards
                legend="Where"
                name="kind"
                value={v.kind}
                onValueChange={(k) => chooseKind(k as SiteKind)}
                options={KINDS.map((k) => ({ value: k, label: SITE_COPY[k].label, disabled: k === "own_page" && ownPageTaken, description: k === "own_page" && ownPageTaken ? "You have one already." : undefined }))}
              />
            ) : null}
            <Field label="Name" hint="Only your team sees it." required>
              <Input name="name" value={v.name} onChange={(e) => setV({ ...v, name: e.currentTarget.value })} maxLength={REVIEW_LIMITS.name} required autoComplete="off" />
            </Field>
            {own ? null : (
              <Field label="The review link" hint={SITE_COPY[v.kind].hint} required>
                <Input name="url" value={v.url} inputMode="url" placeholder="https://" onChange={(e) => setV({ ...v, url: e.currentTarget.value })} maxLength={REVIEW_LIMITS.url} required autoComplete="off" spellCheck={false} />
              </Field>
            )}
            <Field label="The button's words" required>
              <Input name="buttonLabel" value={v.buttonLabel} onChange={(e) => setV({ ...v, buttonLabel: e.currentTarget.value })} maxLength={REVIEW_LIMITS.label} required autoComplete="off" />
            </Field>
            {own ? (
              <>
                <Field label="The question on the page" required>
                  <Textarea name="prompt" value={v.prompt} onValueChange={(t) => setV({ ...v, prompt: t })} maxLength={REVIEW_LIMITS.prompt} rows={2} showCount required />
                </Field>
                <Field label="The words a customer agrees to" hint="Kept with each agreement as it was given: a change applies to agreements made after it." required>
                  <Textarea name="agreement" value={v.agreement} onValueChange={(t) => setV({ ...v, agreement: t })} maxLength={REVIEW_LIMITS.agreement} rows={4} showCount required />
                </Field>
              </>
            ) : null}
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/** Remove is shown and off, with why, where this person may not remove it. */
export function ReviewSiteActions({ name, edit, remove, own = false, disabledReason }: { name: string; edit: Omit<Parameters<typeof ReviewSiteDialog>[0], "mode" | "open" | "onOpenChange">; remove: () => Promise<ActionState>; own?: boolean; disabledReason?: string }) {
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(0);
  return (
    <>
      <RowActions
        label={`Actions for ${name}`}
        actions={[
          {
            label: "Edit",
            icon: <Icon name="pencil-line" />,
            run: () => {
              setOpened((n) => n + 1);
              setOpen(true);
            },
          },
          {
            label: disabledReason ? `Remove (${disabledReason})` : "Remove",
            icon: <Icon name="trash" />,
            tone: "danger",
            disabled: Boolean(disabledReason),
            done: "Removed",
            confirm: {
              title: `Remove ${name}?`,
              message: own
                ? "Customers can no longer write new words here. Everyone who already agreed keeps their own page, where they can withdraw at any time. It cannot be brought back."
                : "A review request no longer asks there. Past emails and testimonials stay. It cannot be brought back.",
              confirmLabel: "Remove",
            },
            run: remove,
          },
        ]}
      />
      {/* Drawn afresh each time it opens, from the site as it is. */}
      <ReviewSiteDialog key={opened} {...edit} mode="edit" open={open} onOpenChange={setOpen} />
    </>
  );
}

export function AskForReviews({ sites, action, disabledReason }: { sites: Array<{ id: string; name: string }>; action: (prev: ActionState, form: FormData) => Promise<ActionState>; disabledReason?: string }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>(sites.slice(0, 1).map((s) => s.id));
  if (disabledReason) {
    return (
      <Button variant="primary" disabled title={disabledReason}>
        <Icon name="star" /> Ask for reviews
      </Button>
    );
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className={buttonClass({ variant: "primary" })}>
        <Icon name="star" /> Ask for reviews
      </DialogTrigger>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>Ask for reviews</DialogTitle>
        <DialogDescription className="growth-dialog-desc">An email with a button for each site you tick, up to three. You choose who gets it next: everyone on a topic, or a segment that does not use survey answers.</DialogDescription>
        <div className="growth-stack-tight growth-ask-rule">
          <p className="growth-ask-rule-line">
            <strong>{GATING_WORDS.title}.</strong> {GATING_WORDS.why}
          </p>
          <MoreAbout title="What is refused">{GATING_WORDS.refused}</MoreAbout>
        </div>
        <ActionForm
          action={action}
          footer={
            <FormActions>
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Making the email…">
                Make the email
              </SubmitButton>
            </FormActions>
          }
        >
          <fieldset className="growth-stack-tight">
            <legend className="growth-muted">Where to ask</legend>
            {sites.map((s) => (
              <Checkbox
                key={s.id}
                name="site"
                value={s.id}
                label={s.name}
                checked={picked.includes(s.id)}
                disabled={!picked.includes(s.id) && picked.length >= REVIEW_LIMITS.sitesPerEmail}
                onCheckedChange={(on: boolean) => setPicked((now) => (on ? [...now, s.id] : now.filter((x) => x !== s.id)))}
              />
            ))}
          </fieldset>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
