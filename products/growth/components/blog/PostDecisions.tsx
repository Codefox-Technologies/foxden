"use client";

import { useEffect, useState, type ReactNode } from "react";
import NextLink from "next/link";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass, Chip } from "@/packages/brand/react/controls";
import { WallTime } from "@/components/social/WallTime";
import { Dialog, DialogContent, DialogDescription, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert } from "@/packages/brand/react/Notice";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { askerOf, ReleaseCard } from "@/components/review/ReleaseCard";
import { BLOG_LIMITS } from "@/lib/blog/words";
import { RELEASE_SAYS } from "@/lib/outward/release-words";
import { DraftSocialPost, plannedWords, type Share } from "./SharePost";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

/**
 * Anyone who can use Growth decides; an agent never does, and no tool publishes or sends back an ask.
 * Publishing carries the fingerprint the record was drawn with; Unpublish and Take off the schedule are
 * never held.
 */

/** The time a person chooses is on their clock. */
function useZone(): string {
  const [zone, setZone] = useState("");
  useEffect(() => setZone(Intl.DateTimeFormat().resolvedOptions().timeZone), []);
  return zone;
}

/**
 * It stays drawn while the record is drawn again after publishing (`canPublish` hides only its button),
 * so its success state outlives the post becoming live.
 */
export function PublishPost({ address, changes, fixes, fingerprint, live, primary, publish, share, editHref, canPublish = true, older = null }: { address: string; changes: readonly string[]; fixes: readonly string[]; fingerprint: string; live: boolean; primary: boolean; publish: Run; share: Share; editHref: string; canPublish?: boolean; /** A translation older than its base: never a stop. */ older?: string | null }) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState("");
  const [done, setDone] = useState<{ outcome: "published" | "scheduled"; notice: string } | null>(null);
  const zone = useZone();
  const verb = at ? "Schedule" : live ? "Publish the changes" : "Publish";
  const openChange = (o: boolean) => {
    setOpen(o);
    if (!o) {
      setDone(null);
      setAt("");
    }
  };
  return (
    <Dialog open={open} onOpenChange={openChange}>
      {canPublish ? (
        <Button type="button" variant={primary ? "primary" : "secondary"} onClick={() => setOpen(true)}>
          <Icon name="rocket" />
          {live ? "Publish changes" : "Publish"}
        </Button>
      ) : null}
      <DialogContent size="md" closeLabel="Close">
        {done ? (
          <>
            <DialogTitle>{done.outcome === "scheduled" ? "It is scheduled" : "It is live"}</DialogTitle>
            <DialogDescription>{done.notice}</DialogDescription>
            <div className="growth-stack growth-dialog-body">
              <p className="growth-blog-done-address">
                <Icon name={done.outcome === "scheduled" ? "calendar-clock" : "globe"} />
                {done.outcome === "published" ? (
                  <a className="fx-link" href={address} target="_blank" rel="noreferrer">
                    {address.replace(/^https?:\/\//, "")}
                  </a>
                ) : (
                  <span>{address.replace(/^https?:\/\//, "")}</span>
                )}
              </p>
              <section className="growth-blog-done-share" aria-labelledby="growth-blog-done-share">
                <h3 id="growth-blog-done-share" className="growth-blog-done-head">
                  Share it
                </h3>
                <p className="growth-muted">
                  A social post draft with the post&apos;s link and its card, planned {plannedWords(done.outcome === "published")}. It goes nowhere until someone schedules it.
                </p>
              </section>
              <FormActions>
                <Button type="button" variant="ghost" onClick={() => openChange(false)}>
                  Not now
                </Button>
                <DraftSocialPost share={share} primary />
              </FormActions>
            </div>
          </>
        ) : (
          <>
            <DialogTitle>{live ? "Publish the changes?" : "Publish this post?"}</DialogTitle>
            <DialogDescription>
              It goes live at <strong>{address.replace(/^https?:\/\//, "")}</strong>
              {at ? " at the time you choose" : " at once"}, for anyone with the address, and in the blog&apos;s feed.{live ? "" : " Once it is live or scheduled its address stays as it is: people may have it."}
            </DialogDescription>
            <div className="growth-stack growth-dialog-body">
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
                onSuccess={(state: ActionState<{ outcome?: string }>) => {
                  if (state.outcome === "published" || state.outcome === "scheduled") setDone({ outcome: state.outcome, notice: state.notice ?? "" });
                  else {
                    toast(state.notice ?? "Published.", { tone: "success" });
                    openChange(false);
                  }
                }}
                footer={
                  <FormActions>
                    <Button type="button" variant="ghost" onClick={() => openChange(false)}>
                      {fixes.length ? "Close" : "Not yet"}
                    </Button>
                    {fixes.length ? (
                      <NextLink className={buttonClass({ variant: "primary" })} href={editHref}>
                        Fix it in the editor
                      </NextLink>
                    ) : (
                      <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel={at ? "Scheduling…" : "Publishing…"}>
                        {verb}
                      </SubmitButton>
                    )}
                  </FormActions>
                }
              >
                {fixes.length ? null : (
                  <WallTime
                    name="at"
                    label="Publish at a time instead of now"
                    timeLabel="Time"
                    clearable
                    value={at}
                    onValueChange={setAt}
                    timeZone={zone || undefined}
                    hint={at && zone ? `On your own clock: ${zone}. The post is checked again at that time.` : "Leave it empty to publish now."}
                  />
                )}
                <input type="hidden" name="zone" value={zone} />
                <input type="hidden" name="fingerprint" value={fingerprint} />
              </ActionForm>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Confirmed({ label, icon, busyLabel, ask, run, done, fallback }: { label: string; icon: "eye-off" | "calendar-x"; busyLabel: string; ask: { title: string; message: string; confirmLabel: string }; run: () => Promise<ActionState>; done: string; fallback: string }) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button"
      variant="secondary"
      loading={busy}
      loadingLabel={busyLabel}
      onClick={() =>
        void confirm(ask).then(async (ok) => {
          if (!ok) return;
          setBusy(true);
          try {
            const answer = await answerOf(run());
            if (answer.error) toastError(fallback, answer.error);
            else toast(answer.notice ?? done, { tone: "success" });
          } finally {
            setBusy(false);
          }
        })
      }
    >
      <Icon name={icon} />
      {label}
    </Button>
  );
}

export function UnpublishPost({ name, unpublish }: { name: string; unpublish: () => Promise<ActionState> }) {
  return (
    <Confirmed
      label="Unpublish"
      icon="eye-off"
      busyLabel="Taking it down…"
      ask={{ title: `Take ${name} off the blog?`, message: "Its address answers that there is no post there, and it leaves the blog's lists and feed, until you publish it again. Its draft and its versions stay.", confirmLabel: "Unpublish" }}
      run={unpublish}
      done="It is off the blog."
      fallback="Still live"
    />
  );
}

export function UnschedulePost({ name, unschedule }: { name: string; unschedule: () => Promise<ActionState> }) {
  return (
    <Confirmed
      label="Take off the schedule"
      icon="calendar-x"
      busyLabel="Taking it off…"
      ask={{ title: `Take ${name} off the schedule?`, message: "Nothing goes live at that time. The version it would have published is kept.", confirmLabel: "Take it off" }}
      run={unschedule}
      done="It is off the schedule."
      fallback="Still scheduled"
    />
  );
}

export interface PostAskView {
  postId: string;
  versionId: string;
  number: number;
  askedBy: { name: string; agent: boolean } | null;
  askedAt: string;
  /** The time it asks to go at, or null for now. */
  askedFor: string | null;
  /** The time asked for has passed: publishing it now. */
  forPassed: boolean;
  note: string | null;
  draftMoved: boolean;
  blocked: string | null;
  html: string;
  address: string;
}

export function PostAskCard({ ask, decide, publish, sendBack, older = null }: { ask: PostAskView; decide: boolean; publish: () => Promise<ActionState>; sendBack: Run; /** A translation older than its base. */ older?: string | null }) {
  const later = ask.askedFor && !ask.forPassed ? ask.askedFor : null;
  return (
    <ReleaseCard
      {...askerOf(ask)}
      asks={`publish version ${ask.number}`}
      release={
        decide
          ? {
              says: RELEASE_SAYS.blogPost(ask.address.replace(/^https?:\/\//, ""), Boolean(later)),
              blocked: ask.blocked,
              release: { shape: "bare", act: publish },
              failWords: "Not published",
              sendBack: { shape: "form", act: sendBack, fields: {} },
              reasonMax: BLOG_LIMITS.reason,
              stays: "Nothing goes live.",
            }
          : null
      }
    >
          <div className="growth-waiting-facts">
            {ask.askedFor ? (
              <Chip tone={ask.forPassed ? "warning" : "info"}>
                {ask.forPassed ? (
                  "The time it asked for has passed: it would go now"
                ) : (
                  <span className="growth-blog-time">
                    For <LocalTime at={ask.askedFor} format="datetime" />
                  </span>
                )}
              </Chip>
            ) : (
              <Chip tone="neutral">As soon as a person publishes it</Chip>
            )}
            {ask.draftMoved ? <Chip tone="info">The draft has changed since it was asked</Chip> : null}
          </div>
          {older ? <Alert tone="warning">{older}</Alert> : null}
          <div className="growth-page-record-preview">
            <PreviewFrame html={ask.html} title={`Version ${ask.number}, as a reader would see it`} scale={0.5} height={320} eager />
          </div>
          <Link asChild>
            <NextLink className="growth-page-look" href={`/blog/${ask.postId}?look=${ask.number}#look`}>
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

/** Move's fields start empty: Move with nothing chosen is refused, never a move to the same moment. */
export function ScheduledCard({ at, number, draftMoved, archived, move, scheduleDraft, unschedule }: { at: string; by: string | null; number: number; draftMoved: boolean; archived: boolean; move: Run; scheduleDraft: Run | null; unschedule?: ReactNode }) {
  const zone = useZone();
  const [when, setWhen] = useState("");
  return (
    <section className="growth-blog-scheduled" aria-label={`Version ${number}'s schedule`}>
      <div className="growth-stack">
        <p className="growth-blog-goes">
          <Icon name="calendar-clock" />
          <span className="growth-blog-time">
            Goes live <LocalTime at={at} format="datetime" />
          </span>
        </p>
        {draftMoved && scheduleDraft ? (
          <div className="growth-blog-moved">
            <Chip tone="info">The draft has changed since it was scheduled</Chip>
            <ActionForm
              action={scheduleDraft}
              onSuccess={(state) => toast(state.notice ?? "Scheduled.", { tone: "success" })}
              footer={
                <SubmitButton className={buttonClass({ variant: "secondary", size: "sm" })} pendingLabel="Scheduling…">
                  Schedule this draft instead
                </SubmitButton>
              }
            />
          </div>
        ) : null}
      </div>
      {archived ? null : (
        <ActionForm
          action={move}
          className="growth-blog-move"
          onSuccess={(state) => toast(state.notice ?? "Moved.", { tone: "success" })}
          footer={
            <div className="growth-actions">
              <SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Moving…">
                <Icon name="calendar-clock" />
                Move
              </SubmitButton>
              {unschedule}
            </div>
          }
        >
          <WallTime name="at" label="Move it to" timeLabel="Time" value={when} onValueChange={setWhen} timeZone={zone || undefined} />
          <input type="hidden" name="zone" value={zone} />
        </ActionForm>
      )}
    </section>
  );
}

export function PostVersionActions({ postId, number, restore, archived }: { postId: string; number: number; restore: () => Promise<ActionState>; archived: boolean }) {
  const confirm = useConfirm();
  return (
    <div className="growth-actions">
      <NextLink className={buttonClass({ size: "sm", variant: "ghost" })} href={`/blog/${postId}?look=${number}#look`}>
        Look
      </NextLink>
      {archived ? null : (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() =>
            void confirm({ title: `Bring version ${number} into the draft?`, message: "It replaces the draft as it stands. Nothing goes live until you publish or schedule it.", confirmLabel: "Bring it back", tone: "primary" }).then(async (ok) => {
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
