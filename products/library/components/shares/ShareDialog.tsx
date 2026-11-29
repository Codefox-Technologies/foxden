"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { formatDate, formatDateTime, formatRelativeTime } from "@codefox/shared/format";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { Person } from "@/packages/brand/react/Avatar";
import { copyText, CopyField } from "@/packages/brand/react/copy";
import { Chip, Field, Input, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger, useConfirm } from "@/packages/brand/react/Dialog";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Alert } from "@/packages/brand/react/Notice";
import { readChoice, writeChoice } from "@/packages/brand/react/storage";
import { Segmented } from "@/packages/brand/react/Filter";
import { Accordion } from "@/packages/brand/react/Navigation";
import { toast, toastError } from "@/packages/brand/react/toast-store";
import { LinkIcon, MailIcon, ShareIcon } from "@/components/icons";
import type { ShareDialogView, ShareListItem } from "@/lib/shares/read";
import { saveTyped } from "@/components/live/typed";
import { colleagueAddressAction, createShareAction, revokeShareAction, type ShareState } from "./actions";

/**
 * Share (design §8.4): this page, one version of it read only, with a colleague, with someone outside by
 * email, or by a link. The dialog reads the page's shares as it opens, lists who each reaches and who
 * opened it, and stops any of them. A link is shown once, as it is made: only its digest is kept.
 */

/** The dialog's view, read with a GET (app/api/pages/[id]/shares): opening Share writes nothing. Its times come back as dates. */
async function readShares(pageId: string): Promise<ShareDialogView | { error: string }> {
  try {
    const res = await fetch(`/api/pages/${encodeURIComponent(pageId)}/shares`, { cache: "no-store" });
    const text = await res.text();
    const view = JSON.parse(text, (key, value) => (typeof value === "string" && ["createdAt", "expiresAt", "stoppedAt", "at"].includes(key) ? new Date(value) : value));
    // Only ever read because Share was pressed (or a share just made or stopped): its failure is the person's to hear.
    if ("error" in view) toastError("Could not read this page's shares", new Error(view.error));
    return view;
  } catch (error) {
    toastError("Could not read this page's shares", error);
    return { error: "Could not read this page's shares. Check your connection, then open Share again." };
  }
}

type Mode = "member" | "email" | "link";

const MODES = [
  { value: "member", label: "A colleague" },
  { value: "email", label: "Someone outside" },
  { value: "link", label: "A link" },
] as const;

/** The way this person shared last, so the dialog opens on it (most people share the same way each time). */
const MODE_KEY = "library:share-mode";
const isMode = (v: string): v is Mode => MODES.some((m) => m.value === v);

const versionLabel = (v: { number: number; name: string | null }, latest: number) =>
  `Version ${v.number}${v.name ? `, ${v.name}` : ""}${v.number === latest ? " (the latest)" : ""}`;

/** Named versions first, and the latest named one chosen (§6.4: a share pins a named version). */
function VersionField({ view, allowLatest }: { view: ShareDialogView; allowLatest: boolean }) {
  const latest = view.latest ?? 0;
  return (
    <Field label="Version" hint={allowLatest ? "A version stays as it is. A link can follow the latest instead, whatever is saved after." : "A version stays as it is, whatever is saved after."}>
      <Select name="version" defaultValue={String(view.preselect ?? latest)} search={view.versions.length > 8}>
        {allowLatest && <option value="latest">Always the latest version</option>}
        {view.versions.map((v) => (
          <option key={v.number} value={v.number}>{versionLabel(v, latest)}</option>
        ))}
      </Select>
    </Field>
  );
}

function ExpiryField({ view }: { view: ShareDialogView }) {
  return (
    <Field
      label="Expires after (days)"
      // The box's own default (LIBRARY_SHARE_EXPIRY_DAYS) is filled in, so the hint says so.
      hint={`${view.defaultExpiryDays ? `${view.defaultExpiryDays} days unless you change it. ` : ""}Blank: it does not expire. You can stop it at any time.`}
    >
      <Input name="expiresInDays" type="number" inputMode="numeric" min={1} max={3650} defaultValue={view.defaultExpiryDays ?? ""} />
    </Field>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return <Alert tone="info" role="note">{children}</Alert>;
}

function NewShareForm({ pageId, view, mode, onMade }: { pageId: string; view: ShareDialogView; mode: Mode; onMade: () => void }) {
  const [link, setLink] = useState<string | null>(null);
  /** The address outside the organisation named after a first press of Send; the second press sends to it. */
  const [outsideTo, setOutsideTo] = useState<string | null>(null);
  /** Why the address typed is not someone outside (a colleague's), said at the first press. */
  const [notOutside, setNotOutside] = useState<string | null>(null);
  const outsideBlocked = mode !== "member" && !view.outside.allowed ? (view.outside as { why: string }).why : null;
  const noMail = mode === "email" && !view.mail ? "Sending to someone outside checks their address with a code by email, and this Vulpes is not set up to send email. A manager sets it up in Settings, under Email." : null;
  const blocked = outsideBlocked ?? noMail;
  if (link) {
    return (
      <div className="lib-stack" aria-label="Your new link">
        <CopyField value={link} label="The link" action="Copy link" />
        <p className="fx-hint">Copy it now: Vulpes keeps only a fingerprint of it, so it cannot show it again. Make a new link if this one is lost.</p>
        <div>
          <button type="button" className="fx-btn fx-btn-sm" onClick={() => setLink(null)}>Make another link</button>
        </div>
      </div>
    );
  }
  return (
    <ActionForm<ShareState>
      key={mode}
      action={createShareAction.bind(null, pageId)}
      className="lib-stack lib-share-form"
      onSubmit={(event) => {
        // Sending outside the organisation names who will read it first, and sends on the second press (den gate G6).
        if (mode !== "email") return;
        const to = String(new FormData(event.currentTarget).get("email") ?? "").trim();
        if (to === outsideTo) return;
        event.preventDefault();
        setNotOutside(null);
        // A colleague's address is not called outside: the server knows who is in the organisation.
        void colleagueAddressAction(to).then((why) => (why ? setNotOutside(why) : setOutsideTo(to)), () => setOutsideTo(to));
      }}
      // A refusal ("Jonah can already open this page in its space") is said once, in the form, where the focus goes (readiness L75).
      errorClassName="fx-form-error"
      onError={() => setOutsideTo(null)}
      onSuccess={(state) => {
        setOutsideTo(null);
        if (state.link) {
          setLink(state.link);
          // A link is made to be sent, so it is on the clipboard already; the field below still shows it.
          void copyText(state.link).then((ok) =>
            ok ? toast("Link made and copied", { tone: "success" }) : toastError("Link made, but not copied", new Error("Copy it from the field below.")),
          );
        }
        // Anything else done is said once, in the form ("Shared. They will find it under Shared with me."), not in a
        // toast over the dialog's title as well.
        onMade();
      }}
    >
      <input type="hidden" name="kind" value={mode} />
      {blocked && <Notice>{blocked}</Notice>}
      {mode !== "link" && (
        <Field label="Their email address" hint={mode === "member" ? "Someone in your organisation. They read it under Shared with me, and nothing else in the space." : "They are sent a link, and a code to this address each time they open it."}>
          <Input
            name="email"
            type="email"
            required
            autoComplete="off"
            disabled={!!blocked}
            data-autofocus=""
            // Another address is asked about afresh: the button and the notices were about the one before.
            onChange={(event) => {
              if (event.currentTarget.value.trim() === outsideTo) return;
              setOutsideTo(null);
              setNotOutside(null);
            }}
          />
        </Field>
      )}
      <VersionField view={view} allowLatest={mode === "link"} />
      {mode !== "member" && <ExpiryField view={view} />}
      {mode === "email" && notOutside && <p className="fx-form-error" role="alert">{notOutside}</p>}
      {mode === "email" && outsideTo && (
        <Notice>
          {outsideTo} is outside your organisation: once sent, they can read this one version, with a code to that address each time they open it.
        </Notice>
      )}
      {mode === "link" && (
        <>
          <Field label="Name it (optional)" hint="For you and your colleagues, in this list: who the link is for.">
            <Input name="label" maxLength={120} autoComplete="off" disabled={!!blocked} placeholder="Northwind board pack" />
          </Field>
          <Field label="Password (optional)" hint="At least 12 characters. Send it some other way than the link.">
            <Input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={256} disabled={!!blocked} />
          </Field>
          <label className="lib-choice">
            <input type="checkbox" name="verify" disabled={!!blocked || !view.mail} />
            <span className="lib-choice-text">
              <span className="lib-choice-label">Ask for their email address</span>
              <span className="fx-hint">{view.mail ? "Whoever opens it is sent a code to check their address, and you see who opened it." : "Needs email, which this Vulpes is not set up to send."}</span>
            </span>
          </label>
        </>
      )}
      <div>
        {/* A link needs nothing typed, so the focus waits on its button: S, then Enter, makes it and copies it. */}
        <button type="submit" className="fx-btn fx-btn-primary" disabled={!!blocked} data-autofocus={mode === "link" ? "" : undefined}>
          {mode === "member" ? "Share" : mode === "email" ? (outsideTo ? `Send to ${outsideTo}` : "Send") : "Make link"}
        </button>
      </div>
    </ActionForm>
  );
}

function shareFacts(s: ShareListItem): string[] {
  const facts = [s.followsLatest ? "The latest version" : s.version ? `Version ${s.version}` : "Its version has gone"];
  if (s.stoppedAt) facts.push(s.expiresAt && s.stoppedAt.getTime() === s.expiresAt.getTime() ? `ended ${formatDate(s.stoppedAt)}` : `stopped ${formatRelativeTime(s.stoppedAt)}`);
  else if (s.expiresAt) facts.push(`until ${formatDate(s.expiresAt)}`);
  if (s.password) facts.push("password");
  if (s.kind === "link" && s.verify) facts.push("asks for an address");
  facts.push(`by ${s.by}, ${formatRelativeTime(s.createdAt)}`);
  return facts;
}

function ShareRowView({ pageId, share, onChange }: { pageId: string; share: ShareListItem; onChange: () => void }) {
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const stop = async () => {
    const ok = await confirm({ title: `Stop sharing with ${share.who}?`, message: `${share.kind === "link" ? "The link" : "It"} stops opening at once. Who opened it stays on record.`, confirmLabel: "Stop sharing", tone: "danger" });
    if (!ok) return;
    start(async () => {
      try {
        const result = await revokeShareAction(pageId, share.id);
        if (result.error) toastError("Could not stop the share", new Error(result.error));
        else {
          toast(result.notice ?? "Stopped.", { tone: "success" });
          onChange();
        }
      } catch (error) {
        toastError("Could not stop the share", error);
      }
    });
  };
  const opened = share.views.count === 0 ? "Not opened yet" : `Opened ${share.views.count === 1 ? "once" : `${share.views.count} times`}, last ${formatRelativeTime(share.views.recent[0]!.at)}`;
  return (
    <li className="lib-share-row">
      <div className="lib-share-who">
        {share.kind === "member" ? (
          <Person name={share.who} detail={share.detail ?? undefined} />
        ) : (
          <span className="lib-share-outside">
            <span className="lib-share-glyph" aria-hidden="true">{share.kind === "email" ? <MailIcon /> : <LinkIcon />}</span>
            <span className="lib-share-name">{share.who}</span>
            {share.kind === "link" && share.who !== "Anyone with the link" && <Chip tone="quiet">Link</Chip>}
          </span>
        )}
        <span className="lib-share-meta">{shareFacts(share).join(" · ")}</span>
        {share.views.count > 0 ? (
          <details className="lib-share-views">
            <summary>{opened}</summary>
            <ul>
              {share.views.recent.map((v, i) => (
                <li key={i}>
                  <span>{formatDateTime(v.at)}</span>
                  <span>{v.who ?? "Someone with the link"}</span>
                  <span className="lib-share-meta">{v.browser}{v.version ? ` · read version ${v.version}` : ""}</span>
                </li>
              ))}
            </ul>
          </details>
        ) : (
          <span className="lib-share-meta">{opened}</span>
        )}
      </div>
      {!share.stoppedAt && (
        <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" onClick={stop} disabled={pending} aria-label={`Stop sharing with ${share.who}`}>
          Stop sharing
        </button>
      )}
    </li>
  );
}

export function ShareDialog({ pageId, title, rooms = false }: { pageId: string; title: string; /** Rooms are on here: someone outside can be sent to a room instead, where reading is seen. */ rooms?: boolean }) {
  const [view, setView] = useState<ShareDialogView | { error: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>("member");
  const pick = (next: Mode) => {
    setMode(next);
    writeChoice(MODE_KEY, next);
  };
  const router = useRouter();
  const [pending, start] = useTransition();
  const load = () => start(async () => setView(await readShares(pageId)));
  // It opens once its shares are read, so it names who sees the page already from its first frame (den gate G6).
  const show = () =>
    start(async () => {
      setMode(readChoice(MODE_KEY, MODES.map((m) => m.value)) ?? "member");
      // A share pins a version: what was typed since the last one is made one first, so "the latest" it offers holds it.
      if (await saveTyped()) router.refresh();
      setView(await readShares(pageId));
      setOpen(true);
    });
  // The form's first field takes the focus as the dialog opens, and again when the way of sharing changes.
  const ready = open && view !== null && !("error" in view);
  useEffect(() => {
    if (ready) document.querySelector<HTMLElement>(".lib-share-form [data-autofocus]:not(:disabled)")?.focus();
  }, [ready, mode]);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setView(null);
      }}
    >
      <DialogTrigger
        className="fx-btn"
        data-page-action="share"
        aria-keyshortcuts="S"
        aria-busy={pending && !open ? true : undefined}
        onClick={(event) => {
          event.preventDefault();
          if (!pending) show();
        }}
      >
        <ShareIcon />
        <span>Share</span>
      </DialogTrigger>
      <DialogContent size="md" closeLabel="Close" aria-label={`Share ${title}`}>
        <DialogTitle>Share &ldquo;{title}&rdquo;</DialogTitle>
        <DialogDescription>One version, read only. Links inside it show as plain text, and nothing else in its space is reachable.</DialogDescription>
        {!view ? (
          <p className="lib-muted" role="status">Reading its shares…</p>
        ) : "error" in view ? (
          <Notice>{view.error}</Notice>
        ) : (
          <div className="lib-stack">
            <Segmented label="Share with" options={MODES} value={mode} onValueChange={(v) => isMode(v) && pick(v)} />
            {/* Both ways out stay, and each says when to use the other (readiness L04, owner). */}
            {mode !== "member" && rooms && (
              <p className="fx-hint">
                A share is a quick read-only copy{mode === "link" ? ", with a password and an expiry if you want them" : ""}. To see who read what and answer their questions, put the page in a room.{" "}
                <button
                  type="button"
                  className="fx-link"
                  onClick={() => {
                    setOpen(false);
                    setView(null);
                    // The page's own "Add to a room", opened as its button would be.
                    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-page-action="room"]')?.click());
                  }}
                >
                  Add to a room
                </button>
              </p>
            )}
            <NewShareForm pageId={pageId} view={view} mode={mode} onMade={load} />
            <section className="lib-stack" aria-labelledby="share-list">
              <h3 id="share-list" className="lib-group-label">Shared now</h3>
              {view.shares.length ? (
                <ul className="lib-share-list">
                  {view.shares.map((s) => <ShareRowView key={s.id} pageId={pageId} share={s} onChange={load} />)}
                </ul>
              ) : view.stopped.length ? (
                <p className="lib-muted">Nothing shared now.</p>
              ) : (
                <EmptyState bare title="Not shared yet" hint="Whoever you share it with shows up here, with who has opened it." />
              )}
              {/* What stopped stays on record, with who opened it, as the stop's confirm says (readiness L32). */}
              {view.stopped.length > 0 && (
                <Accordion
                  items={[
                    {
                      value: "stopped",
                      title: `Stopped (${view.stopped.length})`,
                      content: (
                        <ul className="lib-share-list">
                          {view.stopped.map((s) => <ShareRowView key={s.id} pageId={pageId} share={s} onChange={load} />)}
                        </ul>
                      ),
                    },
                  ]}
                />
              )}
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
