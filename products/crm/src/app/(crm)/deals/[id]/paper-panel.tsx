"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useActionState, useToastError } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { toast } from "@brand/react/toast-store";
import { useRouter } from "next/navigation";
import { Check, Copy, ExternalLink, FileText, Pencil, RotateCw, Send } from "lucide-react";
import { Badge, type BadgeTone, timeAgo } from "@/components/ui";
import type { PaperEvidence, PaperKind, PaperStatus } from "@/db/schema";
import {
  type PaperActionState,
  paperSigningLinkAction,
  preparePaperAction,
  redrawPaperSubjectAction,
  sendPaperAction,
} from "../paper-actions";
import { Dialog, guardSubmit, useConfirm } from "@brand/react/Dialog";
import { ModalContent } from "@/components/modal";
import { buttonClass } from "@brand/react/controls";
import { RecordCard } from "@/components/record/parts";

export interface PaperCardRow {
  id: string;
  kind: PaperKind;
  /** The line its template fills, which the panel names: purpose or scope. */
  line: "purpose" | "scope";
  status: PaperStatus;
  error: string | null;
  corsacUrl: string | null;
  createdAt: string;
  updatedAt: string;
  preparedAt: string | null;
  sentAt: string | null;
  completedAt: string | null;
  failedAt: string | null;
  /** What the model drew, with its evidence. */
  subject: string | null;
  subjectConfidence: "high" | "low" | null;
  subjectEvidence: PaperEvidence[];
  /** What a rep wrote over it, if anything. */
  subjectOverride: string | null;
  /** What was actually on the paper when it was sent. */
  sentSubject: string | null;
  /** Fennec facts that went onto the paper, already worded for a person. */
  filled: string[];
  /** Who the draft is bound to — "Thabo Nkosi". */
  counterparty: string | null;
  /** The quote shell, for a `quote` row; null once the rep deleted it. */
  quote: { quoteNo: number; currency: string; status: string | null; lines: number } | null;
  /** A draft nobody sent for longer than `paper_stale_days` (Day 8). */
  stale: boolean;
}

interface PaperPanelLabels {
  title: string;
  /** Each paper kind's word (the pipeline's list, DEAL-01), and the quote's. */
  kind: Record<PaperKind, string>;
  status: Record<PaperStatus, string>;
  subject: Record<"purpose" | "scope", string>;
  evidence: string;
  draftedAs: string;
  generalWording: string;
  lowConfidence: string;
  filledFrom: string;
  open: string;
  send: string;
  sendConfirm: string;
  copyLink: string;
  copied: string;
  clipboardRefused: string;
  retry: string;
  retryDeletedConfirm: string;
  edit: string;
  editSave: string;
  editCancel: string;
  editHint: string;
  editTitle: Record<"purpose" | "scope", string>;
  prepare: Record<PaperKind, string>;
  quoteShell: string;
  quoteRemoved: string;
  prepared: string;
  sent: string;
  signed: string;
  failed: string;
  preparing: string;
  /** The Stale badge, and its tip ("Not sent for more than {days} days"). */
  stale: string;
  staleTip: string;
}

const TONE: Record<PaperStatus, BadgeTone> = {
  preparing: "outline",
  draft: "accent",
  sent: "warning",
  completed: "good",
  declined: "serious",
  voided: "serious",
  expired: "serious",
  discarded: "outline",
  failed: "serious",
};

const fill = (template: string, values: Record<string, string>) =>
  template.replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? "");

/**
 * Play 17's surface: the paper Fennec prepared, where a rep already is.
 *
 * A draft in another product that nobody can see is worse than no draft — the
 * rep does not know it is there, makes one by hand, and now there are two
 * NDAs on one deal. So the card is part of the feature, and it is readable
 * without ever opening Corsac: the purpose line, and the lines of the calls it
 * was drawn from. A draft shows both, and its line is rewritten in a dialog;
 * paper that has gone out reads as one line, since nothing on it can change.
 */
export function PaperPanel({
  dealId,
  papers,
  canPrepare,
  labels,
  locale,
  editKinds,
}: {
  dealId: string;
  papers: PaperCardRow[];
  /** Kinds with a template configured and no paper yet — offered as a button. */
  canPrepare: PaperKind[];
  labels: PaperPanelLabels;
  locale: string;
  /** An admin's "Edit list…" for the pipeline's paper kinds (DEAL-01). */
  editKinds?: ReactNode;
}) {
  // A draft appears within seconds of the stage move, and nothing else tells
  // this page: look again while anything is still being drawn.
  const router = useRouter();
  const preparing = papers.some((p) => p.status === "preparing");
  useEffect(() => {
    if (!preparing) return;
    const timer = setInterval(() => router.refresh(), 4000);
    return () => clearInterval(timer);
  }, [preparing, router]);

  return (
    <RecordCard id="paper" title={labels.title} head={editKinds}>
      {papers.length ? (
        <ul className="divide-y divide-border/60">
          {papers.map((paper) => (
            <li key={paper.id} className="px-5 py-4">
              <PaperItem dealId={dealId} paper={paper} labels={labels} locale={locale} />
            </li>
          ))}
        </ul>
      ) : null}
      {canPrepare.length ? (
        <div className={`flex flex-wrap gap-2 bg-secondary/20 px-5 py-3 ${papers.length ? "border-t border-border/60" : ""}`}>
          {canPrepare.map((kind) => (
            <PaperButton
              key={kind}
              action={preparePaperAction.bind(null, dealId, kind)}
              label={labels.prepare[kind] ?? kind}
              icon={<RotateCw className="size-3.5" />}
            />
          ))}
        </div>
      ) : null}
    </RecordCard>
  );
}

/** Reads the clock, so the spans printing it hydrate with suppressHydrationWarning (see timeAgo in components/ui.tsx). */
function when(paper: PaperCardRow, labels: PaperPanelLabels, locale: string): string {
  if (paper.status === "preparing") return labels.preparing;
  if (paper.completedAt) return `${labels.signed} ${timeAgo(paper.completedAt, locale)}`;
  if (paper.sentAt) return `${labels.sent} ${timeAgo(paper.sentAt, locale)}`;
  if (paper.failedAt) return `${labels.failed} ${timeAgo(paper.failedAt, locale)}`;
  return `${labels.prepared} ${timeAgo(paper.preparedAt ?? paper.createdAt, locale)}`;
}

function PaperItem({
  dealId,
  paper,
  labels,
  locale,
}: {
  dealId: string;
  paper: PaperCardRow;
  labels: PaperPanelLabels;
  locale: string;
}) {
  if (paper.kind === "quote") {
    // The row only says a shell was opened; the quote itself is the truth.
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-foreground">{labels.kind.quote}</span>
        {paper.quote ? (
          <>
            <Badge tone={paper.quote.status === "sent" || paper.quote.status === "accepted" ? "good" : "accent"}>
              {paper.quote.status ?? "draft"}
            </Badge>
            <a href="#quotes" className="text-xs font-medium text-foreground underline-offset-2 hover:underline">
              {fill(labels.quoteShell, {
                no: String(paper.quote.quoteNo),
                currency: paper.quote.currency,
                lines: String(paper.quote.lines),
              })}
            </a>
          </>
        ) : (
          <span className="text-xs text-muted-foreground">{labels.quoteRemoved}</span>
        )}
        <span className="ml-auto text-xs text-muted-foreground" suppressHydrationWarning>
          {when(paper, labels, locale)}
        </span>
      </div>
    );
  }

  const kindLabel = labels.kind[paper.kind] ?? paper.kind;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <FileText className="size-4 text-muted-foreground" aria-hidden />
        <span className="text-sm font-semibold text-foreground">{kindLabel}</span>
        <Badge tone={TONE[paper.status]}>{labels.status[paper.status]}</Badge>
        {paper.stale ? <Badge tone="warning" title={labels.staleTip}>{labels.stale}</Badge> : null}
        {paper.counterparty ? <span className="text-xs text-muted-foreground">· {paper.counterparty}</span> : null}
        <span className="ml-auto text-xs text-muted-foreground" suppressHydrationWarning>
          {when(paper, labels, locale)}
        </span>
      </div>

      {paper.error ? (
        <p className="rounded-lg bg-danger-50 px-3 py-2 text-xs text-danger-700" role="alert">
          {paper.error}
        </p>
      ) : null}
      <Subject dealId={dealId} paper={paper} labels={labels} />
      {paper.filled.length && paper.status === "draft" ? (
        <p className="text-xs text-muted-foreground">
          {labels.filledFrom} {paper.filled.join(", ")}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {paper.corsacUrl && paper.status !== "discarded" ? (
          <a
            href={paper.corsacUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonClass({ size: "sm" })}
          >
            <ExternalLink className="size-3.5" /> {labels.open}
          </a>
        ) : null}
        {paper.status === "draft" ? (
          <PaperButton
            action={sendPaperAction.bind(null, dealId, paper.kind)}
            label={labels.send}
            icon={<Send className="size-3.5" />}
            primary
            confirm={fill(labels.sendConfirm, { kind: kindLabel, name: paper.counterparty ?? "the counterparty" })}
          />
        ) : null}
        {paper.status === "sent" ? <SigningLink dealId={dealId} kind={paper.kind} labels={labels} /> : null}
        {paper.status === "failed" || paper.status === "discarded" ? (
          <PaperButton
            action={preparePaperAction.bind(null, dealId, paper.kind)}
            label={labels.retry}
            icon={<RotateCw className="size-3.5" />}
            // Corsac lets a signed document be deleted too. A person decides.
            confirm={paper.status === "discarded" ? fill(labels.retryDeletedConfirm, { kind: kindLabel }) : undefined}
          />
        ) : null}
      </div>
    </div>
  );
}

function Subject({ dealId, paper, labels }: { dealId: string; paper: PaperCardRow; labels: PaperPanelLabels }) {
  const [editing, setEditing] = useState(false);
  if (paper.kind === "quote" || paper.status === "preparing" || paper.status === "failed") return null;
  const kind = paper.kind;
  const heading = labels.subject[paper.line];
  const out = paper.status !== "draft" && paper.status !== "discarded";
  // What the paper says: what was sent, else what a rep wrote, else what was drawn.
  const shown = (out ? paper.sentSubject : null) ?? paper.subjectOverride ?? paper.subject;
  const drawnDiffers = Boolean(paper.subject && shown && paper.subject.trim() !== shown.trim());

  // Out of Fennec's hands: one line says what it was about.
  if (out) {
    return shown ? (
      <p className="text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{heading}:</span> {shown}
      </p>
    ) : null;
  }

  return (
    <div className="rounded-lg bg-secondary/40 px-3 py-2">
      <div className="flex items-center gap-2">
        <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{heading}</p>
        {paper.status === "draft" ? (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-muted-foreground hover:text-foreground"
          >
            <Pencil className="size-3" /> {labels.edit}
          </button>
        ) : null}
      </div>
      {shown ? (
        <p className="mt-0.5 text-sm text-foreground">{shown}</p>
      ) : (
        <p className="mt-0.5 text-xs text-muted-foreground">
          {paper.subjectConfidence === "low" ? labels.lowConfidence : labels.generalWording}
        </p>
      )}
      {paper.subject && paper.subjectEvidence.length ? (
        <div className="mt-2">
          {drawnDiffers ? (
            <p className="text-xs text-muted-foreground">
              {labels.draftedAs} <span className="italic">{paper.subject}</span>
            </p>
          ) : null}
          <p className="mt-1 text-xs font-semibold text-muted-foreground">{labels.evidence}</p>
          <ul className="mt-1 space-y-1">
            {paper.subjectEvidence.map((e) => (
              <li key={`${e.source}:${e.quote}`} className="border-l-2 border-accent-300 pl-2 text-xs text-muted-foreground italic">
                “{e.quote}”
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <Dialog open={editing} onClose={() => setEditing(false)}>
        <ModalContent title={labels.editTitle[paper.line]} description={labels.editHint}>
          <SubjectEditor
            action={redrawPaperSubjectAction.bind(null, dealId, kind)}
            initial={shown ?? ""}
            labels={labels}
            onDone={() => setEditing(false)}
          />
        </ModalContent>
      </Dialog>
    </div>
  );
}

function SubjectEditor({
  action,
  initial,
  labels,
  onDone,
}: {
  action: (prev: PaperActionState, formData: FormData) => Promise<PaperActionState>;
  initial: string;
  labels: PaperPanelLabels;
  onDone: () => void;
}) {
  const tt = useTranslations("common.toast");
  const [state, formAction, pending] = useActionState<PaperActionState, FormData>(async (prev, formData) => {
    const result = await action(prev, formData);
    if (!result.error) onDone();
    return result;
  }, {}, { saved: tt("saved") });
  return (
    <form action={formAction} className="mt-5 space-y-3">
      <textarea
        name="subject"
        defaultValue={initial}
        maxLength={300}
        rows={3}
        required
        data-autofocus
        className="fx-textarea w-full"
      />
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onDone} className={buttonClass({ size: "sm" })}>
          {labels.editCancel}
        </button>
        <button
          type="submit"
          disabled={pending}
          className={buttonClass({ variant: "primary", size: "sm" })}
        >
          {labels.editSave}
        </button>
      </div>
      {state.error ? (
        <p className="text-xs text-danger-600" role="alert">
          {state.error}
        </p>
      ) : null}
    </form>
  );
}

function PaperButton({
  action,
  label,
  icon,
  primary,
  confirm: confirmText,
}: {
  action: (prev: PaperActionState, formData: FormData) => Promise<PaperActionState>;
  label: string;
  icon: React.ReactNode;
  primary?: boolean;
  confirm?: string;
}) {
  const confirm = useConfirm();
  const tt = useTranslations("common.toast");
  const fail = useToastError();
  // A button has no fields to put a refusal under, so both answers are toasts.
  const [, formAction, pending] = useActionState<PaperActionState, FormData>(async (prev, formData) => {
    const result = await action(prev, formData);
    if (result.error) fail(tt("failedNamed", { name: label }), new Error(result.error));
    else if (result.notice) toast(result.notice, { tone: "success" });
    return result;
  }, {}, { failed: tt("failedNamed", { name: label }) });
  return (
    <form action={formAction} className="contents">
      <button
        type="submit"
        disabled={pending}
        onClick={confirmText ? guardSubmit(confirm, confirmText) : undefined}
        className={buttonClass({ variant: primary ? "primary" : undefined, size: "sm" })}
      >
        {icon} {label}
      </button>
    </form>
  );
}

/**
 * "I'm putting the NDA in the chat now." The link is asked for on click and
 * copied straight to the clipboard; it is never rendered into the page.
 *
 * The clipboard write starts INSIDE the click, with the link as a promise:
 * Safari refuses a write that begins after a network round trip, because the
 * click's permission has expired by then.
 */
function SigningLink({ dealId, kind, labels }: { dealId: string; kind: PaperKind; labels: PaperPanelLabels }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const onClick = async () => {
    setError(null);
    setPending(true);
    const link = paperSigningLinkAction(dealId, kind, {}, new FormData());
    const url = link.then((r) => {
      if (!r.url) throw new Error(r.error ?? "no link");
      return r.url;
    });
    try {
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        await navigator.clipboard.write([
          new ClipboardItem({ "text/plain": url.then((u) => new Blob([u], { type: "text/plain" })) }),
        ]);
      } else {
        await navigator.clipboard.writeText(await url);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      const result = await link.catch(() => ({ error: undefined }) as PaperActionState);
      setError(result.error ?? fill(labels.clipboardRefused, { kind: labels.kind[kind] ?? kind }));
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={onClick}
        disabled={pending}
        className={buttonClass({ variant: "primary", size: "sm" })}
      >
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? labels.copied : labels.copyLink}
      </button>
      {error ? (
        <p className="basis-full text-xs text-danger-600" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}
