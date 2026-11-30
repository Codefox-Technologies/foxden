"use client";

import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  addFieldAction,
  addRecipientAction,
  detectFieldsAction,
  editRecipientAction,
  forgetContactAction,
  redetectFieldsAction,
  removeFieldAction,
  removeRecipientAction,
  updateFieldAction,
  updateSendSettingsAction,
} from "@/app/(dashboard)/documents/actions";
import DocumentActions from "@/components/dashboard/DocumentActions";
import page from "@/components/dashboard/dashboard.module.css";
import PdfPages, { type PageViewport } from "@/components/pdf/PdfPages";
import { attempt } from "@/lib/attempt";
import type { DetectionSummary } from "@/lib/autofields/detect";
import { DEFAULT_CHOICE_OPTIONS, isChoiceType } from "@/lib/documents/field-types";
import type { AddFieldInput, FieldPatch, FieldRow, FieldType } from "@/lib/documents/fields";
import type { AddRecipientInput, RecipientRow } from "@/lib/documents/recipients";
import { isParticipantRole } from "@/lib/documents/roles";
import { Avatar } from "@/packages/brand/react/Avatar";
import { OptionList } from "@/packages/brand/react/Builder";
import { CardFooter, CardSep, SubHead } from "@/packages/brand/react/Card";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Button, Chip, IconButton } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Segmented } from "@/packages/brand/react/Filter";
import { HeadBand } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Workspace } from "@/packages/brand/react/Layouts";
import { MachineLine } from "@/packages/brand/react/MachineLine";
import { personHueMap, type PersonHue } from "@/packages/brand/react/person-hues";
import { IdentCell } from "@/packages/brand/react/Table";
import { dismissToast, toast } from "@/packages/brand/react/Toaster";
import {
  defaultSizeFor,
  fractionToViewport,
  snap,
  viewportToFraction,
  type RectFrac,
  type RectPx,
} from "./builder-logic";
import styles from "./builder.module.css";
import ContactBook, { type Contact } from "./ContactBook";
import FieldInspector from "./FieldInspector";
import FieldPalette, { TYPE_LABELS } from "./FieldPalette";
import RecipientPanel from "./RecipientPanel";
import SendPanel from "./SendPanel";

/**
 * The authoring surface, a Workspace (canon 4.1: the head only, the primary
 * in the task region): Fields on the left (whom a field is for, the palette,
 * detection, the selected field's properties), the PDF in the middle,
 * Signers on the right (order, recipients, the address book, Send). Pick a
 * signer and a field type, click the page to place a default-sized field;
 * drag to move, corner handle to resize (snap to the 0.01 grid); Delete
 * removes the selection. Every mutation is a server action delegating to the
 * draft-guarded services.
 */
export interface BuilderDoc {
  id: string;
  title: string;
  kind: string;
  /** Null on documents uploaded before the count was stored. */
  pageCount: number | null;
  ordering: "parallel" | "sequential";
  emailSubject: string | null;
  emailMessage: string | null;
  otpRequired: boolean;
  signersMayDelegate: boolean;
  reminderCadenceDays: number | null;
  reminderCap: number | null;
  expiresAt: Date | null;
  /** Its owner's or a manager's (`canRemoveDocument`): only they are offered Delete. */
  canRemove: boolean;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * One line for the toast. Names the SOURCE of what was placed, because the
 * three sources carry very different trust: widgets and tags are what the
 * author put in the paper, guesses are ours and need checking.
 */
function detectionSummary(added: number, s: DetectionSummary, duplicates: number): string {
  if (added === 0) {
    if (duplicates > 0) return "Nothing new: those fields are already placed.";
    return "No fields found. Place them yourself, or add {{tags}} to the PDF.";
  }
  const parts: string[] = [];
  if (s.acroform) parts.push(`${s.acroform} from the PDF's form fields`);
  if (s.tag) parts.push(`${s.tag} from tags`);
  if (s.heuristic) parts.push(`${s.heuristic} guessed, check these`);
  const tail: string[] = [];
  if (duplicates) tail.push(`${duplicates} already placed`);
  if (s.skipped.length) tail.push(`${s.skipped.length} unsupported (multi-select, or choices we cannot use)`);
  return (
    `Placed ${added} field${added === 1 ? "" : "s"}: ${parts.join(", ")}.` +
    (tail.length ? ` Skipped ${tail.join(", ")}.` : "")
  );
}

const ERROR_TOAST = "builder-error";
const NOTICE_TOAST = "builder-notice";

export default function BuilderCanvas({
  doc,
  recipients,
  fields,
  suggestionsAvailable,
  mailOff,
  mailSetupHref,
  currentUser,
  contacts,
}: {
  doc: BuilderDoc;
  recipients: RecipientRow[];
  fields: FieldRow[];
  /** Resolved on the server: whether an LLM gateway is configured at all. */
  suggestionsAvailable: boolean;
  /** No mail backend on this instance: Send emails nobody. */
  mailOff: boolean;
  /** Admin's email setup page, or null running alone. */
  mailSetupHref: string | null;
  /** The signed-in sender — offered as a one-click "I sign too" signer. */
  currentUser: { name: string; email: string };
  /** The sender's saved address book (0014), offered in the Signers pane. */
  contacts: Contact[];
}) {
  const [recips, setRecips] = useState<RecipientRow[]>(recipients);
  // The book is local state so a forget disappears at once and an add shows up
  // without a reload; the server row is the record either way.
  const [book, setBook] = useState<Contact[]>(contacts);
  const [flds, setFlds] = useState<FieldRow[]>(fields);
  const [selectedRecipientId, setSelectedRecipientId] = useState<string | null>(
    recipients.find((r) => r.role === "signer")?.id ?? null,
  );
  const [selectedType, setSelectedType] = useState<FieldType>("signature");
  const [selectedFieldId, setSelectedFieldId] = useState<string | null>(null);
  const [ordering, setOrdering] = useState(doc.ordering);
  const [pagesSeen, setPagesSeen] = useState(0);
  const [sendOpen, setSendOpen] = useState(false);
  // A document with no signers cannot take a field, cannot be sent, and cannot
  // run detection — so the form that unblocks all three opens by itself.
  const [adding, setAdding] = useState(() => !recipients.some((r) => r.role === "signer"));
  const confirm = useConfirm();
  const [detecting, setDetecting] = useState(false);

  const signers = recips.filter((r) => r.role === "signer");
  // Everyone with a turn: the signing order carries approvers and viewers too.
  const participants = recips.filter((r) => isParticipantRole(r.role));
  const fieldsFor = (recipientId: string) => flds.filter((f) => f.recipientId === recipientId);
  // A signer with nothing they must fill (no field, or only optional and
  // read-only ones) is the one draft state every control here accepts and the
  // service then refuses at send: they could finish without signing. Derived
  // once: the signer's card warns on it, the pane's foot and the send review
  // block on it.
  const signersWithoutFields = signers.filter((s) => !fieldsFor(s.id).some((f) => f.required && !f.readOnly));
  const selectedField = flds.find((f) => f.id === selectedFieldId) ?? null;
  const detectedCount = flds.filter((f) => f.detectedSource).length;
  const isTemplate = doc.kind === "template";
  // On a template a recipient is a role, and every surface here calls it by its role name (#1049).
  const shown = (r: RecipientRow) => (isTemplate && r.roleName) || r.name;
  const pages = doc.pageCount ?? pagesSeen;

  // One surface, one hue per person (canon 7.9), in order of prominence: the
  // signers, then everyone else on the document, then the address book.
  const hues = personHueMap(
    [...signers, ...recips.filter((r) => r.role !== "signer"), ...book].map((p) => ({ id: p.email.toLowerCase() })),
  );
  const hueOf = (email: string): PersonHue | undefined => hues.get(email.toLowerCase());

  /**
   * The builder's two toasts. Each has a fixed id, so a newer one replaces
   * the older rather than stacking: the error optionally carries a retry
   * for the action that produced it, and the notice is the running status
   * of placing and detecting, which reads longer than a confirmation does.
   * `failed` is the error's options, for `attempt`: every action here that is
   * refused or throws answers with it, and whatever was shown early is put back.
   */
  function failed(retry?: () => void) {
    return { id: ERROR_TOAST, duration: 6000, action: retry ? { label: "Retry", onClick: retry } : undefined };
  }

  function failWith(message: string) {
    toast(message, { ...failed(), tone: "danger" });
  }

  function showNotice(message: string) {
    toast(message, { id: NOTICE_TOAST, duration: 8000 });
  }

  async function handleAddRecipient(input: AddRecipientInput): Promise<boolean> {
    const res = await attempt(
      `Could not add ${input.roleName || input.name || input.email}`,
      () => addRecipientAction(doc.id, input),
      failed(),
    );
    if (res.error || !res.recipient) return false;
    setRecips((rs) => [...rs, res.recipient!]);
    // Mirror what addRecipient just wrote to the book (templates excepted), so
    // the pick list is right for the next add without a round trip.
    if (!isTemplate)
      setBook((b) =>
        b.some((c) => c.email.toLowerCase() === input.email.toLowerCase())
          ? b
          : [...b, { id: `new:${input.email}`, name: input.name, email: input.email }],
      );
    if (res.recipient.role === "signer" && !selectedRecipientId)
      setSelectedRecipientId(res.recipient.id);
    return true;
  }

  async function handleForgetContact(id: string) {
    const gone = book.find((c) => c.id === id);
    setBook((b) => b.filter((c) => c.id !== id));
    // Optimistic: the row leaves at once, and comes back if the server kept it.
    if (id.startsWith("new:") || !gone) return;
    const res = await attempt(
      `Could not forget ${gone.name}. Put back in the address book.`,
      () => forgetContactAction(id),
      failed(),
    );
    if (res.error) setBook((b) => [...b, gone]);
  }

  async function handleEditRecipient(
    id: string,
    patch: { name: string; email: string; roleName?: string },
  ): Promise<boolean> {
    const res = await attempt(
      `Could not update ${patch.roleName || patch.name || patch.email}`,
      () => editRecipientAction(doc.id, id, patch),
      failed(),
    );
    if (res.error || !res.recipient) return false;
    setRecips((rs) => rs.map((r) => (r.id === id ? res.recipient! : r)));
    return true;
  }

  async function handleRemoveRecipient(id: string) {
    const theirs = fieldsFor(id).length;
    const gone = recips.find((r) => r.id === id);
    const name = gone ? shown(gone) : "this recipient";
    if (
      theirs > 0 &&
      !(await confirm({
        title: `Remove ${name}?`,
        message: `The ${plural(theirs, "field")} placed for them ${theirs === 1 ? "is" : "are"} removed too.`,
        confirmLabel: "Remove",
      }))
    )
      return;
    const res = await attempt(`Could not remove ${name}`, () => removeRecipientAction(doc.id, id), failed());
    if (res.error) return;
    setRecips((rs) => rs.filter((r) => r.id !== id));
    if (flds.some((f) => f.recipientId === id && f.id === selectedFieldId))
      setSelectedFieldId(null);
    setFlds((fs) => fs.filter((f) => f.recipientId !== id));
    if (selectedRecipientId === id)
      setSelectedRecipientId(signers.find((s) => s.id !== id)?.id ?? null);
  }

  /** Parallel or in order is saved as it changes, as everything else here is. */
  async function handleOrdering(next: string) {
    const value = next === "sequential" ? "sequential" : "parallel";
    const before = ordering;
    setOrdering(value);
    const res = await attempt(
      "Could not change the signing order. Put back as it was.",
      () => updateSendSettingsAction(doc.id, { ordering: value }),
      failed(),
    );
    if (res.error) setOrdering(before);
  }

  /**
   * From the send review: close it and aim the builder at the signer who has
   * nothing to fill, so the very next click on the page places their first
   * field. The review is a dead end without this — it names the problem in a
   * pane that covers the only place the problem can be fixed.
   */
  function handlePlaceFieldsFor(id: string) {
    setSendOpen(false);
    setSelectedRecipientId(id);
    const who = recips.find((r) => r.id === id);
    const name = who ? shown(who) : "this signer";
    showNotice(`Placing for ${name}. Pick a field type under Fields, then click the page.`);
  }

  async function handleDetect() {
    setDetecting(true);
    try {
      const res = await attempt(
        "Could not detect fields",
        () => detectFieldsAction(doc.id),
        failed(() => void handleDetect()),
      );
      if (res.error || !res.result) return;
      dismissToast(ERROR_TOAST);
      const { added, summary, duplicates } = res.result;
      setFlds((fs) => [...fs, ...added]);
      showNotice(detectionSummary(added.length, summary, duplicates));
    } finally {
      setDetecting(false);
    }
  }

  /**
   * Undo every previously DETECTED field (a hand-placed one is never
   * touched — see redetectFields) and guess again from zero, against
   * today's recipient list. Detect fields only ever adds; this is the one
   * that lets a wrong first pass, or a signer added afterwards, be
   * corrected without deleting guesses one by one.
   */
  async function handleRedetect() {
    if (
      !(await confirm({
        title: "Redetect fields?",
        message: `The ${plural(detectedCount, "field")} detection placed ${detectedCount === 1 ? "is" : "are"} removed and guessed again. Fields you placed by hand are kept.`,
        confirmLabel: "Redetect",
        tone: "primary",
      }))
    )
      return;
    setDetecting(true);
    try {
      const res = await attempt(
        "Could not redetect fields",
        () => redetectFieldsAction(doc.id),
        failed(() => void handleRedetect()),
      );
      if (res.error || !res.result) return;
      dismissToast(ERROR_TOAST);
      const { added, summary, duplicates } = res.result;
      setFlds((fs) => [...fs.filter((f) => !f.detectedSource), ...added]);
      if (selectedFieldId && !added.some((f) => f.id === selectedFieldId)) setSelectedFieldId(null);
      showNotice(`Redetected: ${detectionSummary(added.length, summary, duplicates)}`);
    } finally {
      setDetecting(false);
    }
  }

  /** Place the armed type centred on a point of a page layer (a click, or a palette item dropped). */
  async function placeAt(pageNumber: number, vp: PageViewport, layerEl: HTMLElement, clientX: number, clientY: number) {
    if (!selectedRecipientId) {
      failWith("Add a signer first: every field belongs to someone.");
      return;
    }
    const layer = layerEl.getBoundingClientRect();
    const size = defaultSizeFor(selectedType);
    const wPx = size.w * vp.width;
    const hPx = size.h * vp.height;
    const rect = snap(
      viewportToFraction(vp, {
        x: Math.round(clientX - layer.left - wPx / 2),
        y: Math.round(clientY - layer.top - hPx / 2),
        w: Math.round(wPx),
        h: Math.round(hPx),
      }),
    );
    const input: AddFieldInput = {
      recipientId: selectedRecipientId,
      type: selectedType,
      page: pageNumber,
      ...rect,
      required: selectedType !== "checkbox",
      // A choice field cannot exist without a list: seed one the sender edits
      // in the inspector, the way a read-only toggle seeds its prefill.
      ...(isChoiceType(selectedType) ? { options: [...DEFAULT_CHOICE_OPTIONS] } : {}),
    };
    const res = await attempt("Could not place the field", () => addFieldAction(doc.id, input), failed());
    if (res.error || !res.field) return;
    setFlds((fs) => [...fs, res.field!]);
    setSelectedFieldId(res.field.id);
  }

  async function commitGeometry(field: FieldRow, rect: RectFrac) {
    if (rect.x === field.x && rect.y === field.y && rect.w === field.w && rect.h === field.h)
      return;
    // Optimistic: the box already sits where the user dropped it.
    setFlds((fs) => fs.map((f) => (f.id === field.id ? { ...f, ...rect } : f)));
    const res = await attempt(
      "Could not move the field. Put back where it was.",
      () => updateFieldAction(doc.id, field.id, rect),
      failed(),
    );
    if (res.error || !res.field) {
      setFlds((fs) => fs.map((f) => (f.id === field.id ? field : f)));
      return;
    }
    setFlds((fs) => fs.map((f) => (f.id === field.id ? res.field! : f)));
  }

  async function handlePatch(patch: FieldPatch) {
    if (!selectedField) return;
    const prev = selectedField;
    // Optimistic: toggles and reassignments reflect immediately.
    setFlds((fs) => fs.map((f) => (f.id === prev.id ? ({ ...f, ...patch } as FieldRow) : f)));
    const res = await attempt(
      "Could not save the field. Put back as it was.",
      () => updateFieldAction(doc.id, prev.id, patch),
      failed(),
    );
    if (res.error || !res.field) {
      setFlds((fs) => fs.map((f) => (f.id === prev.id ? prev : f)));
      return;
    }
    setFlds((fs) => fs.map((f) => (f.id === prev.id ? res.field! : f)));
  }

  async function handleDeleteField(id: string) {
    const gone = flds.find((f) => f.id === id);
    const res = await attempt("Could not remove the field", () => removeFieldAction(doc.id, id), failed());
    if (res.error) return;
    setFlds((fs) => fs.filter((f) => f.id !== id));
    setSelectedFieldId((cur) => (cur === id ? null : cur));
    // A removed field is put back by placing it again, so Delete asks nothing and offers Undo (G1).
    if (gone)
      toast(`Removed the ${TYPE_LABELS[gone.type as FieldType] ?? gone.type} field`, {
        action: { label: "Undo", onClick: () => void restoreField(gone) },
      });
  }

  async function restoreField(f: FieldRow) {
    const input: AddFieldInput = {
      recipientId: f.recipientId,
      type: f.type as FieldType,
      page: f.page,
      x: f.x,
      y: f.y,
      w: f.w,
      h: f.h,
      required: f.required,
      readOnly: f.readOnly,
      label: f.label ?? undefined,
      value: f.value ?? undefined,
      options: f.options ?? undefined,
    };
    const res = await attempt("Could not put the field back", () => addFieldAction(doc.id, input), failed());
    if (res.error || !res.field) return;
    setFlds((fs) => [...fs, res.field!]);
    setSelectedFieldId(res.field.id);
  }

  // Delete key removes the selected field (unless typing in a control).
  const deleteRef = useRef<() => void>(() => {});
  deleteRef.current = () => {
    if (selectedFieldId) void handleDeleteField(selectedFieldId);
  };
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Delete") return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable))
        return;
      deleteRef.current();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const required = flds.filter((f) => f.required).length;
  const nameOf = (id: string) => {
    const r = recips.find((x) => x.id === id);
    return r ? shown(r) : "";
  };
  const readiness =
    signers.length === 0
      ? { title: "Add a signer to send", sub: "Every field belongs to someone." }
      : signersWithoutFields.length > 0
        ? {
            title:
              signersWithoutFields.length === 1
                ? `${shown(signersWithoutFields[0])} has nothing to fill`
                : `${signersWithoutFields.length} signers have nothing to fill`,
            sub: "Pick them under Placing for, then place a field, or make one of theirs required.",
          }
        : {
            title: "Ready to send",
            sub: (
              <>
                {plural(flds.length, "field")}, {required} required
                <br />
                {participants.length === 1
                  ? `To ${shown(participants[0])}`
                  : ordering === "sequential"
                    ? `To ${participants.map(shown).join(", then ")}`
                    : `To ${participants.slice(0, -1).map(shown).join(", ")} and ${shown(participants.at(-1)!)}, in parallel`}
              </>
            ),
          };

  const description = [
    pages ? plural(pages, "page") : null,
    `${plural(flds.length, "field")} for ${plural(signers.length, "signer")}`,
    "changes save automatically",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <main className={page.main}>
      <HeadBand composition="workspace" className={page.band}>
        <PageHeader
          back={
            isTemplate
              ? { href: `/documents/${doc.id}?kind=template`, label: "Template details" }
              : { href: `/documents/${doc.id}`, label: "Document details" }
          }
          title={doc.title}
          state={
            isTemplate ? (
              <Chip>Template</Chip>
            ) : (
              <Chip tone="quiet" icon={<Icon name="circle-dashed" />}>
                Draft
              </Chip>
            )
          }
          description={description}
          actions={
            isTemplate ? undefined : (
              <DocumentActions docId={doc.id} title={doc.title} status="draft" kind={doc.kind} canRemove={doc.canRemove} />
            )
          }
        />
      </HeadBand>

      <Workspace
        startLabel="Fields"
        canvasLabel={doc.title}
        endLabel="Signers"
        startCount={flds.length}
        startActions={
          <Button
            size="xs"
            variant="dashed"
            leading={<Icon name="sparkles" />}
            loading={detecting}
            disabled={signers.length === 0}
            onClick={() => void handleDetect()}
          >
            Detect fields
          </Button>
        }
        endCount={recips.length}
        endActions={
          adding ? undefined : (
            <Button size="sm" leading={<Icon name="user-plus" />} onClick={() => setAdding(true)}>
              Add recipient
            </Button>
          )
        }
        start={
          <div className={styles.pane}>
            <FieldInspector
              field={selectedField}
              signers={signers.map((s) => ({ ...s, name: shown(s) }))}
              isTemplate={isTemplate}
              onPatch={(patch) => void handlePatch(patch)}
            />
            {detectedCount > 0 && (
              <div>
                <MachineLine by="Detected" icon={<Icon name="sparkles" />}>
                  {plural(detectedCount, "field")} placed from the PDF · check each before sending
                </MachineLine>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={detecting || signers.length === 0}
                  onClick={() => void handleRedetect()}
                >
                  Redetect
                </Button>
              </div>
            )}
            {signers.length > 0 && (
              <>
                <SubHead>Placing for</SubHead>
                <OptionList
                  label="Placing for"
                  value={selectedRecipientId ?? ""}
                  onValueChange={setSelectedRecipientId}
                  items={signers.map((s) => ({
                    value: s.id,
                    label: shown(s),
                    icon: <Avatar name={shown(s)} size="sm" hue={hueOf(s.email)} />,
                    hint: plural(fieldsFor(s.id).length, "field"),
                  }))}
                />
                <CardSep />
              </>
            )}
            <FieldPalette selected={selectedType} onSelect={setSelectedType} hasSigner={signers.length > 0} />
          </div>
        }
        canvas={
          <div className={styles.stage} onPointerDown={() => setSelectedFieldId(null)}>
            <PdfPages
              pdfUrl={`/api/documents/${doc.id}/pdf`}
              label={doc.title}
              onViewport={(n) => setPagesSeen((seen) => Math.max(seen, n))}
              overlay={(pageNumber, vp) => (
                <div
                  className={`${styles.pageLayer} ${selectedRecipientId ? styles.pageLayerPlacing : ""}`}
                  onPointerDown={(e) => {
                    if (e.target !== e.currentTarget || e.button !== 0) return;
                    void placeAt(pageNumber, vp, e.currentTarget, e.clientX, e.clientY);
                  }}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    void placeAt(pageNumber, vp, e.currentTarget, e.clientX, e.clientY);
                  }}
                >
                  {flds
                    .filter((f) => f.page === pageNumber)
                    .map((f) => (
                      <FieldBox
                        key={f.id}
                        field={f}
                        vp={vp}
                        hue={hueOf(recips.find((r) => r.id === f.recipientId)?.email ?? "")}
                        selected={f.id === selectedFieldId}
                        onSelect={() => setSelectedFieldId(f.id)}
                        onCommit={(rect) => void commitGeometry(f, rect)}
                        toolbar={
                          <>
                            <span className={styles.floatbarName}>
                              {TYPE_LABELS[f.type as FieldType] ?? f.type} · {nameOf(f.recipientId)}
                            </span>
                            <Checkbox
                              size="sm"
                              label="Required"
                              checked={f.required}
                              disabled={f.readOnly}
                              onCheckedChange={(next) => void handlePatch({ required: next })}
                            />
                            <IconButton aria-label="Delete this field" onClick={() => void handleDeleteField(f.id)}>
                              <Icon name="trash-2" />
                            </IconButton>
                          </>
                        }
                      />
                    ))}
                </div>
              )}
            />
          </div>
        }
        end={
          <div className={styles.pane}>
            {participants.length > 1 && (
              <Segmented
                label="Signing order"
                value={ordering}
                onValueChange={(v) => void handleOrdering(v)}
                options={[
                  { value: "parallel", label: "In parallel", icon: <Icon name="users" /> },
                  { value: "sequential", label: "In order", icon: <Icon name="list-ordered" /> },
                ]}
              />
            )}
            <RecipientPanel
              recipients={recips}
              hueOf={hueOf}
              fieldsFor={fieldsFor}
              adding={adding}
              onAddingChange={setAdding}
              onAdd={handleAddRecipient}
              onEdit={handleEditRecipient}
              onRemove={(id) => void handleRemoveRecipient(id)}
              currentUser={isTemplate ? null : currentUser}
              isTemplate={isTemplate}
            />
            {/* Templates excepted: there a recipient is a role placeholder,
                and a real person's address is the wrong thing to offer, and
                nothing is sent from a template. */}
            {!isTemplate && (
              <>
                <CardSep />
                <ContactBook
                  contacts={book}
                  onDocEmails={new Set(recips.map((r) => r.email.toLowerCase()))}
                  hueOf={hueOf}
                  onAdd={async (c) => {
                    await handleAddRecipient({ name: c.name, email: c.email, role: "signer" });
                  }}
                  onForget={handleForgetContact}
                />
                <CardFooter
                  className={styles.sendBar}
                  actions={
                    <Button
                      variant="primary"
                      leading={<Icon name="send" />}
                      disabled={signers.length === 0}
                      onClick={() => setSendOpen(true)}
                    >
                      Send for signature
                    </Button>
                  }
                >
                  <IdentCell title={readiness.title} sub={readiness.sub} />
                </CardFooter>
              </>
            )}
          </div>
        }
      />

      {sendOpen && (
        <SendPanel
          docId={doc.id}
          docTitle={doc.title}
          ordering={ordering}
          signers={signers}
          participants={participants}
          signersWithoutFields={signersWithoutFields}
          hueOf={hueOf}
          onPlaceFields={handlePlaceFieldsFor}
          initialSubject={doc.emailSubject ?? ""}
          initialMessage={doc.emailMessage ?? ""}
          initialOtpRequired={doc.otpRequired}
          initialSignersMayDelegate={doc.signersMayDelegate}
          initialReminderCadenceDays={doc.reminderCadenceDays}
          initialReminderCap={doc.reminderCap}
          initialExpiresAt={doc.expiresAt}
          suggestionsAvailable={suggestionsAvailable}
          mailOff={mailOff}
          mailSetupHref={mailSetupHref}
          onClose={() => setSendOpen(false)}
        />
      )}
    </main>
  );
}

/**
 * One draggable/resizable field box, in its signer's person hue. Drag state
 * lives in a ref (pointer capture on the box); the live rect renders locally
 * and only the drop commits — snapped fractions — to the server. Selected, it
 * turns ink and carries its toolbar.
 */
function FieldBox({
  field,
  vp,
  hue,
  selected,
  onSelect,
  onCommit,
  toolbar,
}: {
  field: FieldRow;
  vp: PageViewport;
  hue: PersonHue | undefined;
  selected: boolean;
  onSelect: () => void;
  onCommit: (rect: RectFrac) => void;
  toolbar: ReactNode;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    mode: "move" | "resize";
    startX: number;
    startY: number;
    orig: RectPx;
  } | null>(null);
  const [live, setLive] = useState<RectPx | null>(null);

  const rect = live ?? fractionToViewport(vp, field);

  function startDrag(e: ReactPointerEvent, mode: "move" | "resize") {
    if (e.button !== 0) return;
    e.stopPropagation();
    onSelect();
    boxRef.current?.setPointerCapture(e.pointerId);
    dragRef.current = {
      mode,
      startX: e.clientX,
      startY: e.clientY,
      orig: fractionToViewport(vp, field),
    };
  }

  function rectFor(d: NonNullable<typeof dragRef.current>, e: ReactPointerEvent): RectPx {
    const dx = Math.round(e.clientX - d.startX);
    const dy = Math.round(e.clientY - d.startY);
    return d.mode === "move"
      ? { ...d.orig, x: d.orig.x + dx, y: d.orig.y + dy }
      : { ...d.orig, w: Math.max(8, d.orig.w + dx), h: Math.max(6, d.orig.h + dy) };
  }

  function onPointerMove(e: ReactPointerEvent) {
    const d = dragRef.current;
    if (!d) return;
    setLive(rectFor(d, e));
  }

  function onPointerUp(e: ReactPointerEvent) {
    const d = dragRef.current;
    dragRef.current = null;
    setLive(null);
    if (!d) return;
    if (Math.abs(e.clientX - d.startX) < 2 && Math.abs(e.clientY - d.startY) < 2) return;
    onCommit(snap(viewportToFraction(vp, rectFor(d, e))));
  }

  const fontSize = Math.max(10, Math.min(Math.round(rect.h * 0.5), 14));
  const tone = hue ?? "azure";
  const atEnd = rect.x + rect.w / 2 > vp.width / 2;
  return (
    <div
      ref={boxRef}
      data-field-id={field.id}
      className={[
        styles.fieldBox,
        field.required ? "" : styles.fieldBoxOptional,
        selected ? styles.fieldBoxSelected : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={
        {
          left: rect.x,
          top: rect.y,
          width: rect.w,
          height: rect.h,
          fontSize,
          "--field-mark": `var(--fx-person-${tone}-mark)`,
          "--field-soft": `var(--fx-person-${tone}-soft)`,
          "--field-ink": `var(--fx-person-${tone}-ink)`,
        } as CSSProperties
      }
      onPointerDown={(e) => startDrag(e, "move")}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      <span className={styles.fieldBoxLabel}>
        {field.label || TYPE_LABELS[field.type as FieldType] || field.type}
      </span>
      {selected && (
        <>
          <div className={styles.resizeHandle} aria-hidden onPointerDown={(e) => startDrag(e, "resize")} />
          {!live && (
            <div
              role="toolbar"
              aria-label="Selected field"
              className={[
                styles.floatbar,
                atEnd ? styles.floatbarEnd : "",
                rect.y + rect.h > vp.height - 56 ? styles.floatbarAbove : "",
              ]
                .filter(Boolean)
                .join(" ")}
              // Never wider than the page beside the field: the label gives way first.
              style={{ maxWidth: (atEnd ? rect.x + rect.w : vp.width - rect.x) - 4 }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              {toolbar}
            </div>
          )}
        </>
      )}
    </div>
  );
}
