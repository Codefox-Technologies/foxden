"use client";

import { addressWith, personLabel } from "@/lib/guest-label";
import { useState } from "react";
import {
  sendDocumentAction,
  setAccessCodeAction,
  suggestInviteAction,
  updateSendSettingsAction,
} from "@/app/(dashboard)/documents/actions";
import { attempt } from "@/lib/attempt";
import { ACCESS_CODE_MAX_LENGTH, ACCESS_CODE_MIN_LENGTH } from "@/lib/access-code-rule";
import type { RecipientRow } from "@/lib/documents/recipients";
import { ROLE_LABELS } from "@/lib/documents/roles";
import { Avatar, Person } from "@/packages/brand/react/Avatar";
import { SubHead } from "@/packages/brand/react/Card";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Button } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { List, ListItem } from "@/packages/brand/react/List";
import { MachineLine } from "@/packages/brand/react/MachineLine";
import { Alert } from "@/packages/brand/react/Notice";
import MailOffHowTo from "@/components/dashboard/MailOffHowTo";
import type { PersonHue } from "@/packages/brand/react/person-hues";
import { SortableList } from "@/packages/brand/react/SortableList";
import { SubmitChordHint, SUBMIT_CHORD_ARIA, useChordSubmit } from "@/packages/brand/react/submit-chord";
import styles from "./builder.module.css";

/**
 * The send review drawer: the signing order (reorderable when it is in
 * order — positions become orderIndex 1..n), subject/message, the OTP
 * step-up, access codes, reminder cadence/cap and optional expiry (§9), and
 * the service's refusals inline. Parallel or in order is chosen in the
 * Signers pane, where it is saved as it changes. Success redirects to the
 * document detail (server-side redirect).
 *
 * The one refusal a sender could previously only discover by pressing Send —
 * a signer with no fields — is stated at the top instead, with the way to fix
 * it, because the fix is on the surface this drawer is covering.
 */

/** Date → the local "YYYY-MM-DDTHH:mm" a datetime-local input wants. */
function toLocalInput(d: Date | null): string {
  if (!d) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Blank (or unparseable) number input → null → instance default. */
function numOrNull(s: string): number | null {
  if (s.trim() === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export default function SendPanel({
  docId,
  docTitle,
  ordering,
  signers,
  participants,
  signersWithoutFields,
  hueOf,
  onPlaceFields,
  initialSubject,
  initialMessage,
  initialOtpRequired,
  initialSignersMayDelegate,
  initialReminderCadenceDays,
  initialReminderCap,
  initialExpiresAt,
  suggestionsAvailable,
  mailOff,
  mailSetupHref,
  onClose,
}: {
  docId: string;
  docTitle: string;
  /** Chosen in the Signers pane. */
  ordering: "parallel" | "sequential";
  signers: RecipientRow[];
  /** Everyone with a turn (signers, approvers, viewers): the signing order lists all of them. */
  participants: RecipientRow[];
  /** Signers with nothing to fill. The service refuses the send on these, so
   *  the drawer says so on open rather than after a round trip. */
  signersWithoutFields: RecipientRow[];
  hueOf: (email: string) => PersonHue | undefined;
  /** Close the drawer and aim the builder at that signer. */
  onPlaceFields: (recipientId: string) => void;
  initialSubject: string;
  initialMessage: string;
  initialOtpRequired: boolean;
  initialSignersMayDelegate: boolean;
  initialReminderCadenceDays: number | null;
  initialReminderCap: number | null;
  initialExpiresAt: Date | null;
  /** Whether an LLM gateway is reachable. False on any self-hosted instance,
   *  and the control is then absent rather than disabled — a greyed button
   *  advertising a feature the operator cannot enable is worse than none. */
  suggestionsAvailable: boolean;
  /** No mail backend: Send still opens the document for signature, and emails nobody. */
  mailOff: boolean;
  /** Admin's email setup page, or null running alone (`MailOffHowTo`). */
  mailSetupHref: string | null;
  onClose: () => void;
}) {
  const [order, setOrder] = useState(participants.map((s) => ({ id: s.id, label: s.name, row: s })));
  // An invite subject is formulaic, and an empty one is the commonest reason a
  // signer misses the mail. Prefill it from the document; the sender can edit
  // it, and whatever they send is what gets stored. The MESSAGE stays empty on
  // purpose: it goes out over the sender's name, so we do not write it for them.
  const [subject, setSubject] = useState(initialSubject || `Please sign: ${docTitle}`);
  const [message, setMessage] = useState(initialMessage);
  const [otpRequired, setOtpRequired] = useState(initialOtpRequired);
  const [signersMayDelegate, setSignersMayDelegate] = useState(initialSignersMayDelegate);
  // Access codes typed this session, by recipient id. Never read back from the
  // server: only a hash is stored, so a signer who already has a code shows
  // blank and keeps it unless the sender types a new one.
  const [codes, setCodes] = useState<Record<string, string>>({});
  const [cadence, setCadence] = useState(
    initialReminderCadenceDays === null ? "" : String(initialReminderCadenceDays),
  );
  const [cap, setCap] = useState(initialReminderCap === null ? "" : String(initialReminderCap));
  const [expiry, setExpiry] = useState(toLocalInput(initialExpiresAt));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  // What the fields held before a suggestion overwrote them. Non-null is also
  // what marks the current text as suggested rather than typed.
  const [undoTo, setUndoTo] = useState<{ subject: string; message: string } | null>(null);

  /**
   * Fill both fields from the gateway's suggestion, keeping the way back.
   * Nothing is written until the sender presses this, and one press undoes it.
   */
  async function suggest() {
    setSuggesting(true);
    const res = await attempt("Could not suggest an invite", () => suggestInviteAction(docId));
    setSuggesting(false);
    if (res.error) return;
    // No gateway, or a reply that did not survive validation. Say nothing and
    // leave what the sender typed alone.
    if (!res.suggestion) return;
    setUndoTo({ subject, message });
    setSubject(res.suggestion.subject);
    setMessage(res.suggestion.message);
  }

  function undoSuggestion() {
    if (!undoTo) return;
    setSubject(undoTo.subject);
    setMessage(undoTo.message);
    setUndoTo(null);
  }

  async function send() {
    setError(null);
    const typed = signers
      .map((s) => ({ signer: s, code: (codes[s.id] ?? "").trim() }))
      .filter((c) => c.code !== "");
    const short = typed.find(
      (c) => c.code.length < ACCESS_CODE_MIN_LENGTH || c.code.length > ACCESS_CODE_MAX_LENGTH,
    );
    if (short) {
      setError(
        `The access code for ${short.signer.name} must be ${ACCESS_CODE_MIN_LENGTH} to ${ACCESS_CODE_MAX_LENGTH} characters`,
      );
      return;
    }
    setSending(true);
    // The drawer is one form: a refusal or a failed request is said in its alert, and in a toast.
    for (const { signer, code } of typed) {
      const res = await attempt(`Could not save the access code for ${signer.name}`, () =>
        setAccessCodeAction(docId, signer.id, code),
      );
      if (res.error) {
        setError(res.error);
        setSending(false);
        return;
      }
    }
    const settings = await attempt("Could not save the send settings", () =>
      updateSendSettingsAction(docId, {
        ordering,
        emailSubject: subject.trim() || null,
        emailMessage: message.trim() || null,
        otpRequired,
        signersMayDelegate,
        reminderCadenceDays: numOrNull(cadence),
        reminderCap: numOrNull(cap),
        expiresAt: expiry === "" ? null : new Date(expiry),
        signerOrder: order.map((o) => o.id),
      }),
    );
    if (settings.error) {
      setError(settings.error);
      setSending(false);
      return;
    }
    const res = await attempt(`Could not send ${docTitle}`, () => sendDocumentAction(docId));
    // On success the action redirects and never returns here.
    if (res?.error) {
      setError(res.error);
      setSending(false);
    }
  }

  // Cmd/Ctrl+Enter sends, from the message field and from every control in
  // the drawer below it. Guarded on the same condition the button is, so the
  // chord cannot send a document with a signer who has no fields on it.
  const canSend = !sending && signers.length > 0 && signersWithoutFields.length === 0;
  const onChordKeyDown = useChordSubmit(canSend && (() => void send()));
  const person = (r: RecipientRow) => {
    const role = r.role === "approver" || r.role === "viewer" ? ROLE_LABELS[r.role] : null;
    return <Person name={personLabel(r.name, r.email)} detail={addressWith(r.email, role ?? undefined)} hue={hueOf(r.email)} />;
  };

  return (
    <Dialog open onClose={onClose}>
      <DialogContent variant="drawer" onKeyDown={onChordKeyDown}>
        <DrawerHeader title="Review and send" />
        <div className={styles.sendBody}>
          {mailOff && (
            <Alert data-testid="send-mail-off" tone="warning" live="off" title="Mail is off: nobody will be emailed">
              Sending opens the document for signature. You then copy each signer&apos;s link from the document page and
              pass it on yourself, and a one-time email code cannot arrive. <MailOffHowTo adminHref={mailSetupHref} />
            </Alert>
          )}
          {signersWithoutFields.length > 0 && (
            <Alert
              tone="warning"
              live="assertive"
              title={
                signersWithoutFields.length === 1
                  ? "One signer has nothing to fill"
                  : `${signersWithoutFields.length} signers have nothing to fill`
              }
            >
              Every signer needs at least one required field before the document can go out, or they could finish without signing.
              <List variant="dense" label="Signers with nothing to fill">
                {signersWithoutFields.map((s) => (
                  <ListItem
                    key={s.id}
                    title={personLabel(s.name, s.email)}
                    sub={addressWith(s.email)}
                    trail={
                      <Button size="xs" onClick={() => onPlaceFields(s.id)}>
                        Place fields
                      </Button>
                    }
                  />
                ))}
              </List>
            </Alert>
          )}

          <section className={styles.sendSection}>
            <SubHead>Signing order</SubHead>
            {ordering === "sequential" ? (
              <>
                <p className="fx-hint">Invites go out one at a time, in this order. Drag, or Alt and an arrow key, to change it.</p>
                <SortableList label="Signing order" items={order} onReorder={setOrder} renderItem={(o) => person(o.row)} />
              </>
            ) : (
              <>
                <p className="fx-hint">Everyone is invited at once.</p>
                <List variant="dense" label="Signers">
                  {participants.map((r) => (
                    <ListItem
                      key={r.id}
                      title={personLabel(r.name, r.email)}
                      sub={addressWith(r.email, r.role === "approver" || r.role === "viewer" ? ROLE_LABELS[r.role] : undefined)}
                      lead={<Avatar name={r.name} size="md" hue={hueOf(r.email)} />}
                    />
                  ))}
                </List>
              </>
            )}
          </section>

          <section className={styles.sendSection}>
            <SubHead>Email</SubHead>
            <Field label="Subject">
              <Input
                value={subject}
                placeholder="Please sign: …"
                onValueChange={(v) => {
                  setSubject(v);
                  setUndoTo(null);
                }}
              />
            </Field>
            <Field label="Message" optional hint="A note to include in the invite.">
              <Textarea
                value={message}
                autoGrow
                maxRows={10}
                onValueChange={(v) => {
                  setMessage(v);
                  // Once the sender edits it, the text is theirs and the undo no
                  // longer describes anything they would recognise.
                  setUndoTo(null);
                }}
              />
            </Field>
            {suggestionsAvailable && !undoTo && (
              <Button size="xs" variant="dashed" leading={<Icon name="sparkles" />} loading={suggesting} onClick={() => void suggest()}>
                Suggest
              </Button>
            )}
            {/* Attribution and the way back, under the fields that changed: the
                sender asked for this text but did not write it, and both facts
                stay visible until they edit it themselves. */}
            {undoTo && (
              <div className={styles.suggested}>
                <MachineLine by="Suggested" icon={<Icon name="sparkles" />}>
                  from the title and signers · check it before sending
                </MachineLine>
                <Button size="xs" variant="ghost" onClick={undoSuggestion}>
                  Undo
                </Button>
              </div>
            )}
          </section>

          <section className={styles.sendSection}>
            <SubHead>Security</SubHead>
            <Checkbox label="Require a one-time email code" checked={otpRequired} onCheckedChange={setOtpRequired} />
            <Checkbox
              label="Signers may delegate"
              description="A signer who has not started can ask someone else to sign in their place. You are told, and the certificate records it."
              checked={signersMayDelegate}
              onCheckedChange={setSignersMayDelegate}
            />
            <p className="fx-hint">
              An access code is a second step you share with the signer yourself, by phone or chat, so the
              inbox alone is not enough. It is checked before the document is shown, and is never emailed or
              displayed again. Leave blank for none.
            </p>
            {signers.map((s) => (
              <Field
                key={s.id}
                label={`Access code for ${s.name}`}
                optional
                hint={s.authMethod === "email_link_code" ? "An access code is already set. Type a new one to replace it." : undefined}
              >
                <Input
                  autoComplete="off"
                  maxLength={ACCESS_CODE_MAX_LENGTH}
                  value={codes[s.id] ?? ""}
                  onValueChange={(v) => setCodes((c) => ({ ...c, [s.id]: v }))}
                />
              </Field>
            ))}
          </section>

          <section className={styles.sendSection}>
            <SubHead>Reminders and expiry</SubHead>
            <Field label="Days between reminders" hint="Leave blank to use the Settings default. Enter 0 to turn reminders off.">
              <Input type="number" min={0} step={1} inputMode="numeric" value={cadence} placeholder="Settings default" onValueChange={setCadence} />
            </Field>
            <Field label="Maximum reminders per signer" hint="Leave blank to use the Settings default.">
              <Input type="number" min={1} step={1} inputMode="numeric" value={cap} placeholder="Settings default" onValueChange={setCap} />
            </Field>
            <Field label="Signing deadline" hint="Leave blank for no deadline.">
              <Input type="datetime-local" value={expiry} min={toLocalInput(new Date())} onValueChange={setExpiry} />
            </Field>
          </section>

          {error && (
            <Alert tone="danger" size="sm" live="assertive">
              {error}
            </Alert>
          )}
        </div>
        <div className={styles.sendFoot}>
          <Button onClick={onClose} disabled={sending}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => void send()}
            disabled={!canSend}
            loading={sending}
            aria-keyshortcuts={SUBMIT_CHORD_ARIA}
            leading={<Icon name="send" />}
            trailing={!sending && <SubmitChordHint className="fx-kbd" />}
          >
            Send
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
