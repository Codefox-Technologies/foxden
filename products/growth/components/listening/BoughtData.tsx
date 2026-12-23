"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Checkbox } from "@/packages/brand/react/Choice";
import { CodeBlock } from "@/packages/brand/react/CodeBlock";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { CopyField } from "@/packages/brand/react/copy";
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { Link } from "@/packages/brand/react/Link";
import { List, ListItem } from "@/packages/brand/react/List";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { MultiSelect, TagInput } from "@/packages/brand/react/TagInput";
import { toast } from "@/packages/brand/react/Toaster";
import { PROVIDER_COPY, REDDIT_COPY } from "@/lib/listening/sources/words";
import { SourceMark } from "./ItemFace";
import "./sources.css";

/** A door's secret is shown once; the Reddit app's secret is write-only. */

export interface ProviderRow {
  id: string;
  label: string;
  termsUrl: string;
  address: string;
  lastReadAt: string | null;
  lastFound: number;
}

type ProviderState = ActionState & { door?: { name: string; address: string; secret: string } };

export function BoughtData({
  providers,
  manager,
  items,
  maxKeepHours,
  add,
  remove,
}: {
  providers: readonly ProviderRow[];
  manager: boolean;
  items: ReadonlyArray<{ value: string; label: string }>;
  maxKeepHours: number;
  add: (prev: ProviderState, form: FormData) => Promise<ProviderState>;
  remove: (source: string) => Promise<ActionState>;
}) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [door, setDoor] = useState<ProviderState["door"] | null>(null);
  const [removing, setRemoving] = useState<ProviderRow | null>(null);
  const [busy, start] = useTransition();
  return (
    <>
      {providers.length ? (
        <List label={PROVIDER_COPY.title} variant="dense" className="growth-provider-list">
          {providers.map((p) => (
            <ListItem
              key={p.id}
              wrap
              lead={<SourceMark source={`provider:${p.id.replace(/^provider:/, "")}`} network={null} size="row" />}
              title={p.label}
              sub={
                <span className="growth-muted">
                  {p.lastReadAt ? (
                    <>
                      {PROVIDER_COPY.received(p.lastFound)}, <LocalTime at={p.lastReadAt} format="relative" />
                    </>
                  ) : (
                    PROVIDER_COPY.nothingYet
                  )}
                  {/^https?:\/\//i.test(p.termsUrl) ? ", " : null}
                  {/^https?:\/\//i.test(p.termsUrl) ? (
                    <Link href={p.termsUrl} rel="nofollow noopener" target="_blank">
                      {PROVIDER_COPY.terms}
                    </Link>
                  ) : null}
                </span>
              }
              trail={
                manager ? (
                  <Button size="sm" variant="ghost" onClick={() => setRemoving(p)}>
                    {PROVIDER_COPY.remove}
                  </Button>
                ) : undefined
              }
            />
          ))}
        </List>
      ) : null}
      {!providers.length || manager ? (
        <div className="growth-bought-row">
          {providers.length ? null : <p className="growth-muted growth-bought-none">{PROVIDER_COPY.none}</p>}
          {manager ? (
            <Button size="sm" onClick={() => setAdding(true)}>
              <Icon name="plus" size={14} />
              {PROVIDER_COPY.add}
            </Button>
          ) : null}
        </div>
      ) : null}
      {manager ? (
        <Dialog
          open={adding}
          onOpenChange={(open) => {
            setAdding(open);
            if (!open) {
              setDoor(null);
              router.refresh();
            }
          }}
        >
          <DialogContent size="md" closeLabel="Close">
            <DialogTitle>{door ? PROVIDER_COPY.doorTitle : PROVIDER_COPY.addTitle}</DialogTitle>
            <DialogDescription>{door ? PROVIDER_COPY.doorLine : PROVIDER_COPY.addLine}</DialogDescription>
            {door ? (
              <div className="growth-stack">
                <Field label={PROVIDER_COPY.address}>
                  <CopyField value={door.address}>
                    <code className="fx-copy-value">{door.address}</code>
                  </CopyField>
                </Field>
                {/* Not the library's SecretReveal: its warning carries a dash this product's copy never uses. */}
                <Field label={PROVIDER_COPY.secret} hint={PROVIDER_COPY.secretOnce}>
                  <CopyField value={door.secret}>
                    <code className="fx-copy-value">{door.secret}</code>
                  </CopyField>
                </Field>
                <p className="growth-muted growth-dialog-note">{PROVIDER_COPY.signing}</p>
                <CodeBlock code={PROVIDER_COPY.example} language="json" label={PROVIDER_COPY.shape} />
              </div>
            ) : (
              <ActionForm
                action={add}
                onSuccess={(state: ProviderState) => {
                  if (state.door) setDoor(state.door);
                }}
                footer={
                  <FormActions>
                    <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Making it…">
                      {PROVIDER_COPY.addSave}
                    </SubmitButton>
                  </FormActions>
                }
              >
                <div className="growth-stack">
                  <Field label={PROVIDER_COPY.name} required>
                    <Input name="name" maxLength={60} />
                  </Field>
                  <Field label={PROVIDER_COPY.termsUrl} required>
                    <Input name="terms_url" type="url" inputMode="url" placeholder="https://" />
                  </Field>
                  <Checkbox name="licence" label={PROVIDER_COPY.licence} />
                  <Field label={PROVIDER_COPY.keepHours} hint={PROVIDER_COPY.keepHoursHint(maxKeepHours)}>
                    <Input name="keep_hours" type="number" inputMode="numeric" min={1} max={maxKeepHours} step={1} />
                  </Field>
                  <Checkbox name="sends_to_ai" label={PROVIDER_COPY.sendsToAi} />
                  <Field label={PROVIDER_COPY.items} hint={PROVIDER_COPY.itemsHint}>
                    <MultiSelect name="watch_item_ids" options={items} />
                  </Field>
                </div>
              </ActionForm>
            )}
          </DialogContent>
        </Dialog>
      ) : null}
      <ConfirmDialog
        open={!!removing}
        title={removing ? PROVIDER_COPY.removeTitle(removing.label) : ""}
        message={PROVIDER_COPY.removeLine}
        confirmLabel={PROVIDER_COPY.remove}
        busy={busy}
        onCancel={() => setRemoving(null)}
        onConfirm={() =>
          start(async () => {
            const done = await answerOf(remove(removing!.id));
            setRemoving(null);
            toast(done.error ?? done.notice ?? PROVIDER_COPY.removed, { tone: done.error ? "danger" : "success" });
            router.refresh();
          })
        }
      />
    </>
  );
}

export interface RedditApp {
  clientId: string;
  username: string;
  subreddits: string[];
  approved: boolean;
  secretKept: boolean;
}

/** The app's secret is write-only. */
export function RedditDialog({ open, onOpenChange, app, save }: { open: boolean; onOpenChange: (open: boolean) => void; app: RedditApp; save: (prev: ActionState, form: FormData) => Promise<ActionState> }) {
  const router = useRouter();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>{REDDIT_COPY.setUpTitle}</DialogTitle>
        <DialogDescription>{REDDIT_COPY.setUpLine}</DialogDescription>
        <List label="What Reddit asks for" variant="dense" className="growth-reddit-asks">
          <ListItem
            wrap
            title={REDDIT_COPY.approval}
            sub={
              <>
                {REDDIT_COPY.approvalWords}{" "}
                <Link href={REDDIT_COPY.approvalLink} rel="nofollow noopener" target="_blank">
                  Reddit's Responsible Builder Policy
                </Link>
              </>
            }
          />
          <ListItem
            wrap
            title={REDDIT_COPY.agreement}
            sub={
              <>
                {REDDIT_COPY.agreementWords}{" "}
                <Link href={REDDIT_COPY.agreementLink} rel="nofollow noopener" target="_blank">
                  Reddit's Data API Terms
                </Link>
              </>
            }
          />
        </List>
        <ActionForm
          action={save}
          onSuccess={(state: ActionState) => {
            toast(state.notice ?? REDDIT_COPY.savedAgain, { tone: "success" });
            onOpenChange(false);
            router.refresh();
          }}
          footer={
            <FormActions>
              <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Asking Reddit…">
                {REDDIT_COPY.save}
              </SubmitButton>
            </FormActions>
          }
        >
          <div className="growth-stack">
            <Field label={REDDIT_COPY.clientId} hint={REDDIT_COPY.clientIdHint} required>
              <Input name="client_id" defaultValue={app.clientId} autoComplete="off" spellCheck={false} />
            </Field>
            <Field label={REDDIT_COPY.secret} hint={app.secretKept ? REDDIT_COPY.secretKept : REDDIT_COPY.secretHint} required={!app.secretKept}>
              <Input name="secret" type="password" autoComplete="new-password" spellCheck={false} />
            </Field>
            <Field label={REDDIT_COPY.username} hint={REDDIT_COPY.usernameHint} required>
              <Input name="username" defaultValue={app.username} autoComplete="off" spellCheck={false} />
            </Field>
            <Field label={REDDIT_COPY.subreddits} hint={REDDIT_COPY.subredditsHint}>
              <TagInput name="subreddits" defaultValue={app.subreddits} max={20} />
            </Field>
            <Checkbox name="approved" label={REDDIT_COPY.approved} defaultChecked={app.approved} />
            <p className="growth-muted growth-dialog-note">{REDDIT_COPY.never}</p>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
