"use client";

import type { AdoptionMode } from "@codefox/shared/signature/index.ts";
import { useEffect, useRef, useState } from "react";
import PdfPages from "@/components/pdf/PdfPages";
import { buildEmbedMessage, postToHost, type EmbedEventType } from "@/lib/embed/messages";
import type { SavedMarks } from "@/lib/ceremony/signature-identity";
import { FINISH_TEXTS } from "@/lib/legal";
import AccessCodeGate from "./AccessCodeGate";
import ActionDock from "./ActionDock";
import AdoptionModal from "./AdoptionModal";
import PhoneHandoff, { type HandoffPoll } from "./PhoneHandoff";
import ReviewDock from "./ReviewDock";
import { qrSvg } from "@codefox/shared/qr/encode.ts";
import { ApiError } from "@codefox/shared/http/client";
import { type CeremonyField, signApi } from "./api";
import { canFinish, checklist, nextIncompleteField, ownFields } from "./ceremony-logic";
import styles from "./ceremony.module.css";
import { toast, Toaster } from "@/packages/brand/react/Toaster";
import ConsentBanner from "./ConsentBanner";
import DeclineDialog from "./DeclineDialog";
import DelegateDialog from "./DelegateDialog";
import FieldOverlay from "./FieldOverlay";
import FinishScreen from "./FinishScreen";
import PoweredBy from "./PoweredBy";
import TestModeBanner from "./TestModeBanner";
import { OrgFoot, OrgMark } from "@/components/brand/OrgBrand";
import { brandStyle, type OrgBranding } from "@/lib/branding/types";
import { Button } from "@/packages/brand/react/controls";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  useConfirm,
} from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { RowActions } from "@/packages/brand/react/RowActions";
import SignerScreen from "./SignerScreen";

/** Every field commit POSTs immediately. */
export interface ActiveCeremony {
  token: string;
  docTitle: string;
  /** A test document wears its watermark through the whole ceremony. */
  testMode: boolean;
  recipient: { id: string; name: string; email: string; role: string };
  fields: CeremonyField[];
  otpRequired: boolean;
  otpVerified: boolean;
  /** The document waits behind the sender's access code. */
  accessCodeRequired: boolean;
  accessCodeVerified: boolean;
  consented: boolean;
  /** This browser proved the mailbox: a verified code, or signed in to an account at the signer's address. */
  mailboxProven: boolean;
  /** Told only to a browser that proved the mailbox. */
  saved: SavedMarks;
  handoffAvailable: boolean;
  canDelegate: boolean;
  /** The lib/legal.ts wording this document pinned. */
  consentTextVersion: number;
  finishTextVersion: number;
  /** Null for the product's own look. */
  branding?: OrgBranding | null;
  /** Mail is off on this instance (`mailIsOff`): no screen may promise an email. */
  mailOff: boolean;
}

interface Adoption {
  dataUrl: string;
  mode: AdoptionMode;
}

export default function CeremonyView({
  state,
  embedOrigin = null,
  documentId,
}: {
  state: ActiveCeremony;
  /** The one origin this ceremony may post events to; null when not embedded. */
  embedOrigin?: string | null;
  documentId: string;
}) {
  const { token, recipient } = state;
  const embedded = embedOrigin !== null;
  const [fields, setFields] = useState<CeremonyField[]>(state.fields);
  const [consented, setConsented] = useState(state.consented);
  const [otpVerified, setOtpVerified] = useState(state.otpVerified);
  // State, not the props: a code verified here proves the mailbox after the page was rendered, and the saved
  // mark is only named then.
  const [mailboxProven, setMailboxProven] = useState(state.mailboxProven);
  const [saved, setSaved] = useState(state.saved);
  const confirm = useConfirm();
  // "saved": the server holds and applies the initials; this page never has their bytes.
  const [adopted, setAdopted] = useState<{ signature?: Adoption; initials?: Adoption | "saved" }>({});
  const [modalField, setModalField] = useState<CeremonyField | null>(null);
  const [declineOpen, setDeclineOpen] = useState(false);
  const [declined, setDeclined] = useState(false);
  const [delegateOpen, setDelegateOpen] = useState(false);
  const [delegated, setDelegated] = useState(false);
  const [confirmFinish, setConfirmFinish] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [finished, setFinished] = useState(false);
  const [everyoneDone, setEveryoneDone] = useState(false);
  const viewedSentRef = useRef(false);
  // Nothing is offered for signing before the signer can see it: Continue and the docks wait for the first page
  // to paint, and a document that cannot be shown never offers them.
  const [shown, setShown] = useState(false);

  // Approvers and viewers own no fields: they approve or acknowledge.
  const reviewRole =
    recipient.role === "approver" || recipient.role === "viewer" ? recipient.role : null;
  const own = ownFields(fields, recipient.id);
  const todo = checklist(own);
  const nextField = nextIncompleteField(own);
  const finishable = canFinish(own);
  const interactive = shown && consented && (!state.otpRequired || otpVerified);

  function notifyHost(type: EmbedEventType, code?: string) {
    if (!embedOrigin || window.parent === window) return;
    postToHost(
      window.parent,
      embedOrigin,
      buildEmbedMessage(type, { documentId, recipientId: recipient.id }, code),
    );
  }

  useEffect(() => {
    notifyHost("corsac:ready");
    // Once, on mount: ready means the ceremony has rendered.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function showError(message: string) {
    toast(message, { id: "ceremony-error", tone: "danger", duration: 6000 });
  }

  function fail(e: unknown) {
    notifyHost("corsac:error", e instanceof ApiError ? `http_${e.status}` : "request_failed");
    showError(e instanceof Error ? e.message : "Something went wrong");
  }

  function patchField(updated: CeremonyField) {
    setFields((fs) => fs.map((f) => (f.id === updated.id ? updated : f)));
  }

  /** Fired once, after the first PDF page paints: evidence that a person was shown the document. */
  function onFirstPagePainted() {
    setShown(true);
    if (viewedSentRef.current) return;
    viewedSentRef.current = true;
    const url = `/api/sign/${encodeURIComponent(token)}/viewed`;
    if (navigator.sendBeacon) navigator.sendBeacon(url);
    else void fetch(url, { method: "POST", keepalive: true });
  }

  async function insert(
    field: CeremonyField,
    body: Record<string, unknown>,
    opts?: { advance?: boolean },
  ) {
    try {
      const updated = await signApi<CeremonyField>(token, `/fields/${field.id}`, { body });
      patchField(updated);
      if (opts?.advance) advanceFrom(updated);
    } catch (e) {
      fail(e);
    }
  }

  async function activate(field: CeremonyField) {
    if (!interactive) return;
    switch (field.type) {
      case "signature": {
        // The master adoption is this session's or, after a reload, the one evidenced by an inserted signature field.
        const likelyMaster =
          !!adopted.signature ||
          own.some((f) => (f.type === "signature" || f.type === "initials") && f.insertedAt);
        if (!likelyMaster) {
          setModalField(field);
          return;
        }
        try {
          const updated = await signApi<CeremonyField>(token, `/fields/${field.id}`, { body: {} });
          patchField(updated);
          advanceFrom(updated);
        } catch (e) {
          if (e instanceof ApiError && e.status === 422) setModalField(field);
          else fail(e);
        }
        return;
      }
      case "initials": {
        // Initials never reuse the signature master: they send their own PNG, cached per session.
        const cached = adopted.initials;
        if (!cached) {
          setModalField(field);
          return;
        }
        await insert(
          field,
          cached === "saved"
            ? { saved: true }
            : { signaturePngBase64: cached.dataUrl.split(",")[1], signatureMode: cached.mode },
          { advance: true },
        );
        return;
      }
      case "date":
        await insert(field, { value: localToday() }, { advance: true });
        return;
      case "name":
        await insert(field, { value: recipient.name }, { advance: true });
        return;
      case "email":
        await insert(field, { value: recipient.email }, { advance: true });
        return;
      case "dropdown":
      case "radio":
        return;
      case "checkbox":
        // Unchecking is a correction, not progress: do not advance.
        if (field.insertedAt) await clear(field);
        else await insert(field, { value: "checked" }, { advance: true });
        return;
    }
  }

  async function commitText(field: CeremonyField, value: string) {
    if (value === "") {
      if (field.insertedAt) await clear(field);
      return;
    }
    await insert(field, { value });
  }

  async function clear(field: CeremonyField) {
    try {
      await signApi<{ ok: true }>(token, `/fields/${field.id}`, { method: "DELETE" });
      patchField({ ...field, value: null, signatureImageKey: null, insertedAt: null });
    } catch (e) {
      fail(e);
    }
  }

  /**
   * The bytes of a saved mark never travel to the client: the server reads its own copy, checks it against the
   * recorded digest, and writes a signature_reused event, never a fresh adoption.
   */
  const [handoff, setHandoff] = useState<{ id: string; url: string; expiresAt: string } | null>(
    null,
  );

  async function startHandoff() {
    const field = modalField;
    if (!field) return;
    try {
      setHandoff(
        await signApi<{ id: string; url: string; expiresAt: string }>(token, "/handoff", {
          body: { fieldId: field.id },
        }),
      );
    } catch (e) {
      fail(e);
    }
  }

  async function pollHandoff(): Promise<HandoffPoll> {
    if (!handoff) return { state: "discarded" };
    return signApi<HandoffPoll>(token, `/handoff/${handoff.id}`, { method: "GET" });
  }

  /**
   * Accepting chains handoff_captured, discarding chains handoff_discarded. Both are appended here, in the
   * session that authenticated, never by the phone.
   */
  async function decideHandoff(decision: "accept" | "discard") {
    const field = modalField;
    if (!handoff || !field) return;
    try {
      const res = await signApi<CeremonyField | { ok: true }>(token, `/handoff/${handoff.id}`, {
        body: { decision },
      });
      if (decision === "accept") {
        patchField(res as CeremonyField);
        setModalField(null);
        advanceFromAfterModal(res as CeremonyField);
      }
      setHandoff(null);
    } catch (e) {
      fail(e);
    }
  }

  async function useSaved() {
    const field = modalField;
    if (!field) return;
    try {
      let updated: CeremonyField;
      if (field.type === "signature") {
        // The saved signature becomes this document's master before it fills the field.
        await signApi<{ key: string }>(token, "/adopt", { body: { mode: "saved" } });
        updated = await signApi<CeremonyField>(token, `/fields/${field.id}`, { body: {} });
      } else {
        updated = await signApi<CeremonyField>(token, `/fields/${field.id}`, { body: { saved: true } });
        setAdopted((a) => ({ ...a, initials: "saved" }));
      }
      patchField(updated);
      setModalField(null);
      advanceFromAfterModal(updated);
    } catch (e) {
      fail(e);
    }
  }

  async function deleteSaved() {
    const field = modalField;
    if (!field) return;
    const kind = field.type === "initials" ? "initials" : "signature";
    const ok = await confirm({
      title: kind === "initials" ? "Delete your saved initials?" : "Delete your saved signature?",
      message:
        kind === "initials"
          ? "They will no longer be offered on documents sent to you."
          : "It will no longer be offered on documents sent to you.",
      confirmLabel: "Delete",
    });
    if (!ok) return;
    try {
      await signApi<{ deleted: boolean }>(token, `/saved/${kind}`, { method: "DELETE" });
      setSaved((s) => ({ ...s, [kind]: false }));
      if (kind === "initials") setAdopted((a) => (a.initials === "saved" ? { ...a, initials: undefined } : a));
      toast(kind === "initials" ? "Your saved initials were deleted." : "Your saved signature was deleted.", {
        id: "saved-mark",
      });
    } catch (e) {
      fail(e);
    }
  }

  async function adopt(
    dataUrl: string,
    mode: AdoptionMode,
    typedName?: string,
    remember?: boolean,
  ) {
    const field = modalField;
    if (!field) return;
    const pngBase64 = dataUrl.split(",")[1];
    try {
      let row: CeremonyField;
      if (field.type === "signature") {
        await signApi<{ key: string }>(token, "/adopt", {
          body: { mode, typedName, pngBase64, remember },
        });
        row = await signApi<CeremonyField>(token, `/fields/${field.id}`, { body: {} });
        setAdopted((a) => ({ ...a, signature: { dataUrl, mode } }));
      } else {
        row = await signApi<CeremonyField>(token, `/fields/${field.id}`, {
          body: { signaturePngBase64: pngBase64, signatureMode: mode, ...(remember ? { remember } : {}) },
        });
        setAdopted((a) => ({ ...a, initials: { dataUrl, mode } }));
      }
      if (remember) setSaved((s) => ({ ...s, [field.type === "initials" ? "initials" : "signature"]: true }));
      patchField(row);
      setModalField(null);
      advanceFromAfterModal(row);
    } catch (e) {
      fail(e);
    }
  }

  function focusField(field: CeremonyField | null) {
    if (!field) return;
    const box = document.querySelector<HTMLElement>(`[data-field-id="${field.id}"]`);
    box?.scrollIntoView({ behavior: "smooth", block: "center" });
    // Move the caret, not just the viewport, or a keyboard user is left behind.
    box?.querySelector<HTMLElement>("button, input, select")?.focus({ preventScroll: true });
  }

  /**
   * Computed from the updated list: `nextField` was closed over before the insert and still points at the field
   * just filled.
   * Only one-click stamps advance. A text or date edit does not: it would move the caret from under someone
   * still typing.
   */
  function advanceFrom(updated: CeremonyField) {
    const after = own.map((f) => (f.id === updated.id ? updated : f));
    focusField(nextIncompleteField(after));
  }

  /**
   * Wait a frame: closing a modal unmounts it, and the focus trap's cleanup, which runs after this handler,
   * would undo a synchronous advance.
   */
  function advanceFromAfterModal(updated: CeremonyField) {
    requestAnimationFrame(() => advanceFrom(updated));
  }

  async function finish() {
    setFinishing(true);
    try {
      const result = await signApi<{ already: boolean; complete: boolean }>(
        token,
        reviewRole === "approver" ? "/approve" : reviewRole === "viewer" ? "/acknowledge" : "/complete",
      );
      setEveryoneDone(result.complete === true);
      setFinished(true);
      notifyHost("corsac:signed");
    } catch (e) {
      setConfirmFinish(false);
      fail(e);
    } finally {
      setFinishing(false);
    }
  }

  async function decline(reason: string) {
    try {
      await signApi<{ ok: true }>(token, "/decline", { body: { reason } });
      setDeclineOpen(false);
      setDeclined(true);
      notifyHost("corsac:declined");
    } catch (e) {
      fail(e);
    }
  }

  async function delegate(to: { name: string; email: string; reason: string }) {
    try {
      await signApi<{ ok: true }>(token, "/delegate", { body: to });
      setDelegateOpen(false);
      setDelegated(true);
    } catch (e) {
      fail(e);
    }
  }

  if (delegated) {
    return (
      <SignerScreen
        title="You asked someone else to sign"
        branding={state.branding}
        testMode={state.testMode}
        foot={null}
      >
        {state.mailOff
          ? "The sender can see your request on the document and passes them a new link."
          : "They have been emailed a new link, and the sender has been told."}{" "}
        This link no longer works, and no further action is needed from you.
      </SignerScreen>
    );
  }
  if (state.accessCodeRequired && !state.accessCodeVerified)
    return <AccessCodeGate token={token} docTitle={state.docTitle} testMode={state.testMode} embedded={embedded} />;
  if (finished)
    return (
      <FinishScreen
        testMode={state.testMode}
        branding={state.branding}
        role={recipient.role}
        complete={everyoneDone}
        embedded={embedded}
        mailOff={state.mailOff}
      />
    );
  if (declined) {
    return (
      <SignerScreen
        title="You declined this document"
        branding={state.branding}
        testMode={state.testMode}
        foot={embedded ? <PoweredBy /> : undefined}
      >
        The sender has been notified of your reason. No further action is needed.
      </SignerScreen>
    );
  }

  return (
    <div className={styles.root} style={brandStyle(state.branding)}>
      <header className={styles.header}>
        {/* The host app says what the page is, so the title gives way. Decline stays: it is the signer's right. */}
        {embedded ? (
          <PoweredBy header />
        ) : (
          <>
            <OrgMark branding={state.branding} />
            <span className={styles.title}>{state.docTitle}</span>
          </>
        )}
        {reviewRole !== "viewer" && (
          <RowActions
            label="More options"
            className={styles.moreButton}
            actions={[
              {
                label: "Ask someone else to sign",
                icon: <Icon name="user-plus" />,
                hidden: !(state.canDelegate && !consented),
                run: () => setDelegateOpen(true),
              },
              {
                label: reviewRole === "approver" ? "Decline to approve" : "Decline to sign",
                icon: <Icon name="ban" />,
                tone: "danger",
                run: () => setDeclineOpen(true),
              },
            ]}
          />
        )}
      </header>

      {state.testMode && <TestModeBanner banner />}
      <div className={styles.docArea}>
        <PdfPages
          pdfUrl={`/api/sign/${encodeURIComponent(token)}/pdf`}
          onFirstPagePainted={onFirstPagePainted}
          overlay={(pageNumber, vp) => (
            <>
              {fields
                .filter((f) => f.page === pageNumber)
                .map((f) => (
                  <FieldOverlay
                    key={f.id}
                    field={f}
                    vp={vp}
                    own={f.recipientId === recipient.id}
                    interactive={interactive}
                    isNext={interactive && f.id === nextField?.id}
                    signaturePreview={
                      f.type === "initials"
                        ? (typeof adopted.initials === "object" ? adopted.initials.dataUrl : null)
                        : (adopted.signature?.dataUrl ?? null)
                    }
                    onActivate={(field) => void activate(field)}
                    onClear={(field) => void clear(field)}
                    onCommitText={(field, value) => void commitText(field, value)}
                    onEdit={(field) => setModalField(field)}
                  />
                ))}
            </>
          )}
        />
      </div>

      {shown && !consented && (
        <ConsentBanner
          token={token}
          consentTextVersion={state.consentTextVersion}
          otpRequired={state.otpRequired}
          otpVerified={otpVerified}
          embedded={embedded}
          onOtpVerified={(marks) => {
            setOtpVerified(true);
            setMailboxProven(true);
            setSaved(marks);
          }}
          onConsented={() => setConsented(true)}
          onError={showError}
        />
      )}

      {interactive && reviewRole && (
        <ReviewDock
          role={reviewRole}
          busy={finishing}
          onConfirm={() => (reviewRole === "viewer" ? void finish() : setConfirmFinish(true))}
        />
      )}

      {interactive && !reviewRole && (nextField || finishable) && (
        <ActionDock
          items={todo}
          nextField={nextField}
          finishable={finishable}
          busy={finishing}
          onJump={focusField}
          onFinish={() => setConfirmFinish(true)}
        />
      )}

      {confirmFinish && (
        <ConfirmFinishDialog
          title={reviewRole === "approver" ? "Approve this document" : "Finish signing"}
          confirmLabel={reviewRole === "approver" ? "Approve" : "Finish"}
          text={
            reviewRole === "approver"
              ? "By clicking Approve, I confirm that I approve this document."
              : FINISH_TEXTS[state.finishTextVersion]
          }
          busy={finishing}
          onCancel={() => setConfirmFinish(false)}
          onConfirm={() => void finish()}
        />
      )}

      {/*
       * Hidden, not unmounted, while the phone-handoff dialog is open, so it reappears where it left off and two
       * dialogs never stack.
       */}
      {modalField && !handoff && (
        <AdoptionModal
          name={recipient.name}
          kind={modalField.type === "initials" ? "initials" : "signature"}
          saved={saved[modalField.type === "initials" ? "initials" : "signature"]}
          canRemember={mailboxProven}
          onUseSaved={useSaved}
          onDeleteSaved={deleteSaved}
          onUsePhone={
            state.handoffAvailable && modalField.type === "signature"
              ? () => void startHandoff()
              : undefined
          }
          onAdopt={adopt}
          onClose={() => setModalField(null)}
        />
      )}

      {handoff && (
        <PhoneHandoff
          qrSvg={qrSvg(handoff.url)}
          minted={handoff}
          poll={pollHandoff}
          onDecide={decideHandoff}
          onCancel={() => setHandoff(null)}
        />
      )}

      {declineOpen && <DeclineDialog approver={reviewRole === "approver"} onDecline={decline} onClose={() => setDeclineOpen(false)} />}
      {delegateOpen && (
        <DelegateDialog mailOff={state.mailOff} onDelegate={delegate} onClose={() => setDelegateOpen(false)} />
      )}

      {/* At the top: the action dock owns the bottom edge on a phone. */}
      <Toaster placement="top" />

      <OrgFoot branding={state.branding} />
    </div>
  );
}

/** The legally operative step: Finish stays disabled while the seal is being made. */
function ConfirmFinishDialog({
  title,
  confirmLabel,
  text,
  busy,
  onCancel,
  onConfirm,
}: {
  title: string;
  confirmLabel: string;
  text: string;
  busy: boolean;
  onCancel(): void;
  onConfirm(): void;
}) {
  return (
    <Dialog open onClose={onCancel}>
      <DialogContent dismissible={!busy}>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{text}</DialogDescription>
        <DialogFooter>
          <Button size="touch" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="primary" size="touch" loading={busy} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function localToday(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}
