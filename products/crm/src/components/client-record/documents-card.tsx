"use client";

import { useTranslations } from "next-intl";
import { useRef, useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { ClipboardPaste, Download, FileText, Lock, Upload } from "lucide-react";
import { formatBytes } from "@codefox/shared/format";
import type { ActionState } from "@codefox/shared/http/action";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { Dialog, useConfirm } from "@brand/react/Dialog";
import { EmptyState } from "@brand/react/feedback";
import { confirmOptions } from "@brand/react/overlay";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@brand/react/Popover";
import { Field, Input, Select, buttonClass } from "@brand/react/controls";
import { toast, toastError } from "@brand/react/toast-store";
import { ModalContent, ModalFooter } from "@/components/modal";
import { Popup } from "@/components/popup";
import { RecordCard } from "@/components/record/parts";
import { Badge, cx, formatDate, type BadgeTone } from "@/components/ui";
import {
  markDocumentSentAction,
  renameDocumentAction,
  setDocumentStatusAction,
  updateDocumentAction,
} from "@/app/(crm)/client-record-actions";
import { findingsLine, type DocumentItem, type Option } from "./data";
import { DropZone, PasteText, useRecordUpload } from "./upload";

/**
 * The Documents card on a company or an opportunity: what was made for the
 * client, what they gave us and what was sent, each with its kind, audience,
 * status, versions and sends.
 *
 * Saving one is one gesture (founder): drop a file anywhere on
 * the card, paste one while it has focus, or pick one; it is saved at once,
 * its kind guessed, and the guess is a chip that changes with one click. A
 * version holding credential-shaped text says so where the confidential mark
 * is. Every rule is the service's; the card only asks.
 */

const STATUS: Record<DocumentItem["status"], { label: string; tone: BadgeTone }> = {
  draft: { label: "Draft", tone: "neutral" },
  approved: { label: "Approved", tone: "good" },
  sent: { label: "Sent", tone: "accent" },
  received: { label: "Received", tone: "outline" },
  retired: { label: "Retired", tone: "neutral" },
};

const CHANNELS = [
  { value: "email", label: "Email" },
  { value: "data_room", label: "A data room" },
  { value: "messaging", label: "Messaging" },
  { value: "in_person", label: "In person" },
  { value: "other", label: "Other" },
] as const;

const CHANNEL_WORDS: Record<string, string> = { email: "by email", data_room: "through a data room", messaging: "by message", in_person: "in person", other: "" };

export const fileHref = (versionId: string) => `/api/client-documents/${versionId}/file`;

interface RecordPerson {
  contactId: string;
  name: string;
  email: string | null;
}

/** What the arrival read found in a version, in a few words. */
function readWords(version: DocumentItem["versions"][number]): string {
  if (version.extraction === "none") return "no text read";
  return `${version.textChars.toLocaleString("en-GB")} characters of text`;
}

export function DocumentsCard({
  companyId,
  dealId,
  items,
  kinds,
  editKinds,
  people,
  dealTitles,
}: {
  /** Null on an opportunity with no company: nothing can be filed until it has one. */
  companyId: string | null;
  dealId?: string;
  items: DocumentItem[];
  kinds: Option[];
  /** An admin's "Edit list…" for the kinds, beside the line that says how a kind changes. */
  editKinds?: ReactNode;
  people: RecordPerson[];
  /** On a company: which of its opportunities a document is about, by id. */
  dealTitles?: Record<string, string>;
}) {
  // The record words are the workspace's (the catalogue is renamed per request).
  const tr = useTranslations("clientRecord");
  const labelOf = (kind: string) => kinds.find((k) => k.value === kind)?.label ?? kind;
  const { busy, save } = useRecordUpload({ companyId: companyId ?? "", dealId }, labelOf);
  const picker = useRef<HTMLInputElement>(null);
  const live = items.filter((d) => d.status !== "retired");
  const retired = items.filter((d) => d.status === "retired");
  const canFile = companyId !== null;

  return (
    <RecordCard
      id="documents"
      title="Documents"
      head={
        canFile ? (
          <>
            {live.length > 0 ? <span className="text-xs tabular-nums text-muted-foreground">{live.length}</span> : null}
            <button type="button" className={buttonClass({ size: "sm" })} disabled={busy} onClick={() => picker.current?.click()}>
              <Upload className="size-3.5" aria-hidden />
              {busy ? "Saving…" : "Upload"}
            </button>
            <Popup icon={<ClipboardPaste className="size-3.5" aria-hidden />} label="Paste text" title="Paste a document" description="Markdown or plain text, saved as a new document with its kind guessed." dialogSize="lg">
              <PasteText save={save} busy={busy} submit="Save the document" />
            </Popup>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                const files = [...(event.currentTarget.files ?? [])];
                event.currentTarget.value = "";
                if (files.length) void save(files.map((file) => ({ file })));
              }}
            />
          </>
        ) : undefined
      }
    >
      <DropZone label="Documents: drop or paste a file to save it" disabled={!canFile || busy} onParts={(parts) => void save(parts)}>
        {!canFile ? (
          <p className="px-5 py-4 text-sm text-muted-foreground">{tr("documentsNeedCompany")}</p>
        ) : live.length === 0 ? (
          <div className="px-5 py-4">
            <EmptyState
              bare
              headingLevel={3}
              icon={FileText}
              title="No documents yet"
              hint="Drop a file here, paste one, or upload it: it is saved straight away and filed by what it looks like."
            />
          </div>
        ) : (
          <ul className="divide-y divide-border/60">
            {live.map((doc) => (
              <DocumentRow key={doc.id} doc={doc} companyId={companyId} kinds={kinds} people={people} dealTitle={doc.dealId && dealTitles ? dealTitles[doc.dealId] : undefined} />
            ))}
          </ul>
        )}
        {retired.length > 0 ? (
          <details className="border-t border-border/60 px-5 py-3">
            <summary className="cursor-pointer text-xs font-medium text-muted-foreground">Retired ({retired.length})</summary>
            <ul className="mt-2 divide-y divide-border/60">
              {retired.map((doc) => (
                <DocumentRow key={doc.id} doc={doc} companyId={companyId} kinds={kinds} people={people} dealTitle={doc.dealId && dealTitles ? dealTitles[doc.dealId] : undefined} />
              ))}
            </ul>
          </details>
        ) : null}
        {canFile ? (
          <div className="flex items-center gap-2 border-t border-dashed border-border/80 px-5 py-2.5">
            <p className="flex-1 text-xs text-muted-foreground">
              Drop or paste a file anywhere on this card to save it. Up to 25 MB; its kind is guessed and changes with one click.
            </p>
            {editKinds}
          </div>
        ) : null}
      </DropZone>
    </RecordCard>
  );
}

/** The kind as a chip that is its own menu: one click on another kind changes it. */
function KindPicker({ doc, kinds }: { doc: DocumentItem; kinds: Option[] }) {
  const [pending, start] = useTransition();
  const choose = (kind: string) =>
    start(async () => {
      const result = await updateDocumentAction(doc.id, { kind }).catch((err: unknown) => ({ error: (err as Error).message }));
      if (result.error) toast("Could not change the kind", { tone: "danger", description: result.error });
    });
  return (
    <Menu>
      <MenuTrigger
        className={cx("fx-press inline-flex items-center gap-1 rounded-full", pending && "opacity-60")}
        aria-label={`Kind: ${doc.kindLabel}${doc.kindInferred ? ", guessed" : ""}. Change it`}
        title={doc.kindInferred ? "Guessed from the file. Click to change it." : "Change the kind"}
      >
        <Badge tone="outline" className={cx(doc.kindInferred && "border-dashed")}>
          {doc.kindLabel}
          {doc.kindInferred ? <span className="font-normal opacity-75"> · guessed</span> : null}
        </Badge>
      </MenuTrigger>
      <MenuContent align="start">
        {kinds.map((k) => (
          <MenuItem key={k.value} onSelect={() => k.value !== doc.kind && choose(k.value)} aria-current={k.value === doc.kind || undefined}>
            {k.label}
            {k.value === doc.kind ? <span className="ml-auto text-xs text-muted-foreground">{doc.kindInferred ? "guessed" : "now"}</span> : null}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

function DocumentRow({
  doc,
  companyId,
  kinds,
  people,
  dealTitle,
}: {
  doc: DocumentItem;
  companyId: string | null;
  kinds: Option[];
  people: RecordPerson[];
  dealTitle?: string;
}) {
  const latest = doc.versions[0];
  const why = findingsLine(latest?.findings);
  const lastSend = doc.sends[0];
  const labelOf = (kind: string) => kinds.find((k) => k.value === kind)?.label ?? kind;
  const version = useRecordUpload({ companyId: companyId ?? "", documentId: doc.id }, labelOf);
  const picker = useRef<HTMLInputElement>(null);
  const [dialog, setDialog] = useState<null | "paste" | "sent" | "rename">(null);
  const [pending, start] = useTransition();
  const confirm = useConfirm();

  const act = (label: string, run: () => Promise<ActionState>) =>
    start(async () => {
      try {
        const result = await run();
        if (result.error) toast(label, { tone: "danger", description: result.error });
      } catch (err) {
        toastError(label, err);
      }
    });
  const approvable = latest && !(doc.status === "approved" && doc.approvedVersionId === latest.id);

  return (
    <li className={cx("px-5 py-3.5", pending && "opacity-70")} aria-busy={pending || version.busy || undefined}>
      <div className="flex items-start gap-3">
        <FileText size={16} className="mt-0.5 shrink-0 text-[var(--fx-accent-ink)]" aria-hidden />
        <div className="min-w-0 flex-1">
          {latest ? (
            <a href={fileHref(latest.id)} className="block truncate text-sm font-medium hover:text-accent-700" title={`Download ${doc.title}`}>
              {doc.title}
            </a>
          ) : (
            <p className="truncate text-sm font-medium">{doc.title}</p>
          )}
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <KindPicker doc={doc} kinds={kinds} />
            <Badge tone={doc.audience === "client" ? "accent" : "outline"}>{doc.audience === "client" ? "Client may see it" : "Internal"}</Badge>
            {doc.confidential ? (
              <Badge tone="serious">
                <Lock size={11} aria-hidden />
                Confidential
              </Badge>
            ) : null}
            <Badge tone={STATUS[doc.status].tone}>{STATUS[doc.status].label}</Badge>
            {latest ? (
              <span className="text-xs text-muted-foreground">
                Version {latest.version} · {formatBytes(latest.sizeBytes)} · {formatDate(latest.createdAt)}
              </span>
            ) : null}
          </div>
          {why ? <p className="mt-1.5 text-xs text-danger-700">{why}</p> : null}
          {dealTitle && doc.dealId ? (
            <p className="mt-1 text-xs text-muted-foreground">
              About{" "}
              <Link href={`/deals/${doc.dealId}`} className="hover:text-accent-700 hover:underline">
                {dealTitle}
              </Link>
            </p>
          ) : null}
          {lastSend ? (
            <p className="mt-1 text-xs text-muted-foreground">
              Version {lastSend.version} sent to {lastSend.recipient}
              {CHANNEL_WORDS[lastSend.channel] ? ` ${CHANNEL_WORDS[lastSend.channel]}` : ""}, {formatDate(lastSend.sentAt)}
              {doc.sends.length > 1 ? ` (${doc.sends.length} sends)` : ""}
            </p>
          ) : null}
          {doc.versions.length > 1 || doc.sends.length > 0 ? (
            <details className="mt-2">
              <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
                History: {doc.versions.length} {doc.versions.length === 1 ? "version" : "versions"}
                {doc.sends.length ? `, ${doc.sends.length} ${doc.sends.length === 1 ? "send" : "sends"}` : ""}
              </summary>
              <ul className="mt-2 space-y-1.5 text-xs">
                {doc.versions.map((v) => (
                  <li key={v.id} className="flex flex-wrap items-baseline gap-x-2">
                    <a href={fileHref(v.id)} className="inline-flex items-center gap-1 font-medium hover:text-accent-700">
                      <Download size={11} aria-hidden />
                      Version {v.version}
                    </a>
                    <span className="text-muted-foreground">
                      {formatDate(v.createdAt)}
                      {v.createdByName ? `, ${v.createdByName}${v.createdByAgent ? " (agent)" : ""}` : ""} · {formatBytes(v.sizeBytes)} · {readWords(v)}
                      {doc.approvedVersionId === v.id ? " · approved" : ""}
                    </span>
                    {v.note ? <span className="basis-full text-muted-foreground">{v.note}</span> : null}
                    {findingsLine(v.findings) ? <span className="basis-full text-danger-700">{findingsLine(v.findings)}</span> : null}
                  </li>
                ))}
                {doc.sends.map((s) => (
                  <li key={s.id} className="text-muted-foreground">
                    Version {s.version} sent to {s.recipient}
                    {CHANNEL_WORDS[s.channel] ? ` ${CHANNEL_WORDS[s.channel]}` : ""}, {formatDate(s.sentAt)}
                    {s.sentByName ? `, by ${s.sentByName}` : ""}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>

        <Menu>
          <MenuTrigger className="fx-btn fx-btn-ghost fx-btn-icon fx-btn-xs fx-row-actions" aria-label={`Actions for ${doc.title}`} disabled={pending || version.busy}>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="3.5" cy="8" r="1.25" />
              <circle cx="8" cy="8" r="1.25" />
              <circle cx="12.5" cy="8" r="1.25" />
            </svg>
          </MenuTrigger>
          <MenuContent align="end">
            {latest ? (
              <MenuItem asChild>
                <a href={fileHref(latest.id)}>Download version {latest.version}</a>
              </MenuItem>
            ) : null}
            <MenuItem onSelect={() => picker.current?.click()}>Upload a new version</MenuItem>
            <MenuItem onSelect={() => setDialog("paste")}>Paste a new version</MenuItem>
            {approvable ? (
              <MenuItem onSelect={() => act("Could not approve it", () => setDocumentStatusAction(doc.id, "approved", latest.id))}>
                Approve version {latest.version}
              </MenuItem>
            ) : null}
            {latest ? <MenuItem onSelect={() => setDialog("sent")}>Mark sent…</MenuItem> : null}
            {doc.status !== "received" && doc.status !== "retired" ? (
              <MenuItem onSelect={() => act("Could not change it", () => setDocumentStatusAction(doc.id, "received"))}>Mark received from the client</MenuItem>
            ) : null}
            <MenuItem onSelect={() => setDialog("rename")}>Rename…</MenuItem>
            <MenuItem
              onSelect={() =>
                act("Could not change who may see it", () => updateDocumentAction(doc.id, { audience: doc.audience === "client" ? "internal" : "client" }))
              }
            >
              {doc.audience === "client" ? "Make it internal" : "Let the client see it"}
            </MenuItem>
            <MenuItem onSelect={() => act("Could not change it", () => updateDocumentAction(doc.id, { confidential: !doc.confidential }))}>
              {doc.confidential ? "Not confidential" : "Mark confidential"}
            </MenuItem>
            <div role="separator" className="fx-menu-sep" />
            {doc.status === "retired" ? (
              <MenuItem onSelect={() => act("Could not restore it", () => setDocumentStatusAction(doc.id, "draft"))}>Restore</MenuItem>
            ) : (
              <MenuItem
                tone="danger"
                onSelect={() =>
                  void confirm({
                    ...confirmOptions(`Retire “${doc.title}”? It leaves the list and every version is kept; restore it from Retired.`),
                    confirmLabel: "Retire",
                  }).then((yes) => yes && act("Could not retire it", () => setDocumentStatusAction(doc.id, "retired")))
                }
              >
                Retire
              </MenuItem>
            )}
          </MenuContent>
        </Menu>
        <input
          ref={picker}
          type="file"
          hidden
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void version.save([{ file }]);
          }}
        />
      </div>

      <Dialog open={dialog === "paste"} onOpenChange={(open) => !open && setDialog(null)}>
        <ModalContent size="lg" title="Paste a new version" description={`The new text of “${doc.title}”, kept exactly as pasted.`}>
          <PasteText save={version.save} busy={version.busy} submit="Save the version" titled={false} />
        </ModalContent>
      </Dialog>
      <Dialog open={dialog === "sent"} onOpenChange={(open) => !open && setDialog(null)}>
        <ModalContent title="Mark sent" description="Record that a version went to somebody, once it has gone. This sends nothing.">
          <MarkSentForm doc={doc} people={people} />
        </ModalContent>
      </Dialog>
      <Dialog open={dialog === "rename"} onOpenChange={(open) => !open && setDialog(null)}>
        <ModalContent size="sm" title="Rename the document">
          <RenameForm doc={doc} />
        </ModalContent>
      </Dialog>
    </li>
  );
}

function RenameForm({ doc }: { doc: DocumentItem }) {
  const [state, action, pending] = useActionState(renameDocumentAction.bind(null, doc.id), {});
  const ref = useRef<HTMLFormElement>(null);
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(ref, pending, state.error, toastWords("renamed"));
  return (
    <form ref={ref} action={action} className="space-y-3">
      <Field label="Title">
        <Input name="title" defaultValue={doc.title} maxLength={200} required data-autofocus />
      </Field>
      <ModalFooter label="Save" pending={pending} error={state.error} />
    </form>
  );
}

/**
 * Who a version went to, how and when. A person on the record or an address
 * (an address one contact has names them); blank time is now. The browser's
 * offset rides along so the time typed is the one meant.
 */
function MarkSentForm({ doc, people }: { doc: DocumentItem; people: RecordPerson[] }) {
  const [state, action, pending] = useActionState(markDocumentSentAction, {});
  const ref = useRef<HTMLFormElement>(null);
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(ref, pending, state.error, toastWords("markedSent"));
  return (
    <form ref={ref} action={action} className="space-y-3">
      <input type="hidden" name="offsetMinutes" value={String(new Date().getTimezoneOffset())} readOnly suppressHydrationWarning />
      <Field label="Version">
        <Select name="versionId" defaultValue={doc.versions[0]?.id}>
          {doc.versions.map((v) => (
            <option key={v.id} value={v.id}>
              Version {v.version}, {formatDate(v.createdAt)}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="To" hint={people.length ? "Somebody on this record, or an address below." : "Nobody is on this record yet: give an address."}>
        <Select name="contactId" defaultValue="">
          <option value="">Somebody else (give their address)</option>
          {people.map((p) => (
            <option key={p.contactId} value={p.contactId}>
              {p.name}
              {p.email ? `, ${p.email}` : ""}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Email address">
        <Input name="email" type="email" maxLength={320} placeholder="name@example.com" />
      </Field>
      <Field label="How">
        <Select name="channel" defaultValue="email">
          {CHANNELS.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="When" hint="Blank is now.">
        <Input name="sentAt" type="datetime-local" />
      </Field>
      <ModalFooter label="Mark sent" pending={pending} error={state.error} />
    </form>
  );
}
