"use client";

import { useState } from "react";
import NextLink from "next/link";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass, Chip } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { Alert } from "@/packages/brand/react/Notice";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { askerOf, ReleaseCard } from "@/components/review/ReleaseCard";
import { RELEASE_SAYS } from "@/lib/outward/release-words";
import { PAGE_TEST_WORDS } from "@/lib/pages/words";
import "./pages.css";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

/**
 * Publish carries the fingerprint the page was drawn with. Anyone who can use Growth decides on a page;
 * an agent never does, and no tool releases or sends back an ask.
 */

export function PublishButton({
  address,
  changes,
  fixes,
  fingerprint,
  live,
  primary,
  publish,
  editHref,
  testRunning = false,
  older = null,
}: {
  address: string;
  changes: readonly string[];
  fixes: readonly string[];
  fingerprint: string;
  live: boolean;
  primary: boolean;
  publish: Run;
  editHref: string;
  /** Publishing ends a running A/B test, said before the press. */
  testRunning?: boolean;
  /** A translation older than its base: never a stop. */
  older?: string | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button type="button" variant={primary ? "primary" : "secondary"} onClick={() => setOpen(true)}>
        <Icon name="globe" />
        {live ? "Publish changes" : "Publish"}
      </Button>
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>{live ? "Publish the changes?" : "Publish this page?"}</DialogTitle>
        <DialogDescription>
          It goes live at <strong>{address.replace(/^https?:\/\//, "")}</strong> at once, for anyone with the address.{live ? "" : " Once live, its address stays as it is: people may have it."}
        </DialogDescription>
        <div className="growth-stack growth-dialog-body">
          {testRunning && !fixes.length ? <Alert tone="info">{PAGE_TEST_WORDS.publishEnds}</Alert> : null}
          {fixes.length ? (
            <Alert tone="danger" title="It cannot go live yet">
              <ul className="growth-page-list">
                {fixes.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </Alert>
          ) : null}
          {older ? <Alert tone="warning">{older}</Alert> : null}
          {changes.length ? (
            <section className="growth-stack-tight" aria-label="What changes">
              <strong>{live ? "What changes since the live version" : "What goes live"}</strong>
              <ul className="growth-page-list growth-muted">
                {changes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </section>
          ) : null}
          <ActionForm
            action={publish}
            closeDialogOnSuccess
            onSuccess={(state) => toast(state.notice ?? "Published.", { tone: "success" })}
            footer={
              <FormActions>
                <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                  {fixes.length ? "Close" : "Not yet"}
                </Button>
                {fixes.length ? (
                  <NextLink className={buttonClass({ variant: "primary" })} href={editHref}>
                    Fix it in the editor
                  </NextLink>
                ) : (
                  <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Publishing…">
                    {live ? "Publish the changes" : "Publish"}
                  </SubmitButton>
                )}
              </FormActions>
            }
          >
            <input type="hidden" name="fingerprint" value={fingerprint} />
          </ActionForm>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function UnpublishButton({ name, unpublish, testRunning = false }: { name: string; unpublish: () => Promise<ActionState>; testRunning?: boolean }) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button"
      variant="ghost"
      loading={busy}
      loadingLabel="Taking it down…"
      onClick={() =>
        void confirm({ title: `Take ${name} off the web?`, message: `Its address answers that there is no page here until you publish it again. Its draft and its versions stay.${testRunning ? ` ${PAGE_TEST_WORDS.endsWithIt}` : ""}`, confirmLabel: "Unpublish" }).then(async (ok) => {
          if (!ok) return;
          setBusy(true);
          try {
            const done = await answerOf(unpublish());
            if (done.error) toastError("Still live", done.error);
            else toast(done.notice ?? "It is off the web.", { tone: "success" });
          } finally {
            setBusy(false);
          }
        })
      }
    >
      <Icon name="eye-off" />
      Unpublish
    </Button>
  );
}

export interface AskView {
  pageId: string;
  versionId: string;
  number: number;
  askedBy: { name: string; agent: boolean } | null;
  askedAt: string;
  note: string | null;
  /** The draft has changed since the version was asked for. */
  draftMoved: boolean;
  /** What stops the asked version going live now, or null. */
  blocked: string | null;
  html: string;
  /** Where it would go live: the release is bound to it. */
  address: string;
}

export function WaitingAsk({
  ask,
  decide,
  publish,
  sendBack,
  reasonMax,
  testRunning = false,
  older = null,
}: {
  ask: AskView;
  decide: boolean;
  publish: () => Promise<ActionState>;
  sendBack: Run;
  reasonMax: number;
  testRunning?: boolean;
  /** A translation older than its base. */
  older?: string | null;
}) {
  return (
    <ReleaseCard
      {...askerOf(ask)}
      asks={`publish version ${ask.number}`}
      release={
        decide
          ? {
              says: `${RELEASE_SAYS.pageVersion(ask.address.replace(/^https?:\/\//, ""))}${testRunning ? ` ${PAGE_TEST_WORDS.publishEnds}` : ""}`,
              blocked: ask.blocked,
              release: { shape: "bare", act: publish },
              failWords: "Not published",
              sendBack: { shape: "form", act: sendBack, fields: {} },
              reasonMax,
              stays: "Nothing goes live.",
            }
          : null
      }
    >
          {ask.draftMoved ? <Chip tone="info">The draft has changed since it was asked</Chip> : null}
          {older ? <Alert tone="warning">{older}</Alert> : null}
          <div className="growth-page-record-preview">
            <PreviewFrame html={ask.html} title={`Version ${ask.number}, as a visitor would see it`} scale={0.5} height={320} eager />
          </div>
          <Link asChild>
            <NextLink className="growth-page-look" href={`/pages/${ask.pageId}?look=${ask.number}#look`}>
              Look at version {ask.number} on a desktop and a phone
            </NextLink>
          </Link>
          {!decide && ask.blocked ? (
            <Alert tone="danger" title="It cannot go live as it is">
              {ask.blocked}
            </Alert>
          ) : null}
    </ReleaseCard>
  );
}

export function VersionActions({ pageId, number, restore, archived }: { pageId: string; number: number; restore: () => Promise<ActionState>; archived: boolean }) {
  const confirm = useConfirm();
  return (
    <div className="growth-actions">
      <NextLink className={buttonClass({ size: "sm", variant: "ghost" })} href={`/pages/${pageId}?look=${number}#look`}>
        Look
      </NextLink>
      {archived ? null : (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() =>
            void confirm({ title: `Bring version ${number} into the draft?`, message: "It replaces the draft as it stands. Nothing goes live until you publish.", confirmLabel: "Bring it back", tone: "primary" }).then(async (ok) => {
              if (!ok) return;
              const done = await answerOf(restore());
              if (done.error) toastError("Not brought back", done.error);
              else toast(done.notice ?? "It is the draft now.", { tone: "success" });
            })
          }
        >
          Bring into the draft
        </Button>
      )}
    </div>
  );
}
