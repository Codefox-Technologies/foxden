"use client";

import { useState, useTransition } from "react";
import { Checkbox, CheckboxGroup } from "@/packages/brand/react/Choice";
import { Button, Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/packages/brand/react/Dialog";
import { defaultFennecMapping, FENNEC_LEAD_FIELDS } from "@/lib/destinations/fennec-fields";
import {
  SubmitChordHint,
  SUBMIT_CHORD_ARIA,
  useChordFormSubmit,
} from "@/packages/brand/react/submit-chord";

export type DestinationType = "email_notify" | "auto_reply" | "webhook" | "fennec";

/**
 * Per-destination props shaped by the server page. Webhook config carries NO
 * `secretEnc` — the encrypted secret never crosses the RSC boundary; the
 * plaintext is shown exactly once through SecretReveal and is gone.
 */
export type DestinationConfigView =
  | { type: "email_notify"; to: string[]; subject?: string; replyToFieldId?: string }
  | { type: "auto_reply"; emailFieldId: string; includeAnswers: boolean; includeRightsLink: boolean }
  | { type: "webhook"; url: string; events: string[]; profile: "den" | "standard" }
  | { type: "fennec"; mapping: Record<string, string> };

export type DestinationView = {
  id: string;
  type: DestinationType;
  enabled: boolean;
  disabledReason: string | null;
  /** From the destinations ROW column — the digest sweep reads it there, never config. */
  frequency: "immediate" | "hourly" | "daily";
  delivered24h: number;
  failed24h: number;
  config: DestinationConfigView;
};

/** What the dialog submits — the service's FULL-REPLACEMENT input shape. */
export type DestinationInput =
  | { type: "email_notify"; to: string[]; subject?: string; replyToFieldId?: string; frequency: "immediate" | "hourly" | "daily" }
  | { type: "auto_reply"; emailFieldId: string; includeAnswers: boolean; includeRightsLink: boolean }
  | { type: "webhook"; url: string; events: string[]; profile: "den" | "standard" }
  | { type: "fennec"; mapping: Record<string, string> };

export type EmailFieldOption = { id: string; label: string };
export type MappableField = { key: string; label: string; type?: string };

export const TYPE_LABELS: Record<DestinationType, string> = {
  email_notify: "Email notification",
  auto_reply: "Auto-reply",
  webhook: "Webhook",
  fennec: "Fennec",
};

const DIALOG_NOUN: Record<DestinationType, string> = {
  email_notify: "email notification",
  auto_reply: "auto-reply",
  webhook: "webhook",
  fennec: "Fennec destination",
};

const DIALOG_HINT: Record<DestinationType, string> = {
  email_notify: "Send each response, or a digest, to your team.",
  auto_reply: "Email the respondent a confirmation at the address they entered.",
  webhook: "Pampas sends each response to this address, signed so you can check it came from us.",
  fennec: "Create a lead in Fennec from each response.",
};

/** §8's warning, verbatim. */
const AUTO_REPLY_WARNING =
  "this address is not verified; a typo sends the respondent's answers and edit control to a stranger";

/** The events a webhook can be sent, in words; the id is what the receiver sees, shown quietly under it. */
const WEBHOOK_EVENTS: [id: string, words: string][] = [
  ["response.submitted", "A response is submitted"],
  ["response.edited", "A response is edited"],
  ["response.deleted", "A response is deleted"],
  ["recipient.opened", "An invited person opens the form"],
  ["recipient.started", "An invited person starts answering"],
];

// The lead fields a Fennec destination can bind an answer to are ONE list,
// shared with the server's validation: see `lib/destinations/fennec-fields.ts`.

/** Sentence case for the label — "linkedinUrl" reads badly under `capitalize`. */
const FENNEC_LEAD_LABELS: Record<string, string> = {
  firstName: "First name",
  lastName: "Surname",
  jobTitle: "Job title",
  linkedinUrl: "LinkedIn URL",
  hqPhone: "Office number",
  vertical: "Industry",
  companySize: "Company size",
  location: "Country/region",
};

/** Admin error codes → human copy (shared by the dialog, cards, and log). */
/**
 * True for an address on this machine or a private network (localhost, 10.x, 192.168.x, a .local name).
 * The server refuses to deliver there unless it is set up to allow it (OUTBOUND_ALLOW_PRIVATE), so the
 * dialog says so before the destination is saved rather than after the first delivery fails.
 */
export function privateAddress(url: string): boolean {
  let host: string;
  try {
    host = new URL(url.trim()).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    return false;
  }
  return host === "localhost" || /\.(localhost|local|internal)$/.test(host)
    || /^(127|10|0)\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    || host === "::1" || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe80:/.test(host);
}

export function humanError(code: string): string {
  switch (code) {
    case "webhook_url_blocked":
      return "Private and local addresses are blocked on this server.";
    case "pairing_required":
      return "Pair Fennec in Settings first.";
    case "not_found":
      return "This destination no longer exists. Reload the page.";
    case "not_testable":
      return "Only webhook and Fennec destinations can be tested.";
    case "unreachable":
      return "The endpoint could not be reached.";
    case "fennec_no_email":
      return "The test lead has no email. Map an email field first.";
    case "fennec_email_required":
      return "Map a form field to Email. Fennec files each lead by its email address.";
    case "not_replayable":
      return "This delivery can no longer be replayed.";
    case "auto_reply_unavailable":
      return "Not sent: auto-replies go out only when the form has a captcha or the answer is email-verified.";
    case "test_mode":
      return "Not sent: a test-mode answer never creates a Fennec lead or emails the respondent.";
    case "invalid":
      return "Some settings are invalid. Check the fields and try again.";
    default:
      return code;
  }
}

/**
 * One dialog for create AND edit across all four types. Parents mount it
 * conditionally so each open starts from a fresh seed; edit mode never shows
 * secret fields (there are none — webhook secrets are minted server-side).
 */
export function DestinationDialog({
  open,
  onOpenChange,
  type,
  initial,
  emailFields,
  mappableFields,
  submit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  type: DestinationType;
  /** Edit mode when present. */
  initial?: DestinationView;
  emailFields: EmailFieldOption[];
  mappableFields: MappableField[];
  submit: (input: DestinationInput) => Promise<{ error?: string }>;
}) {
  const cfg = initial?.config;
  // email_notify
  const [to, setTo] = useState(cfg?.type === "email_notify" ? cfg.to.join("\n") : "");
  const [subject, setSubject] = useState(cfg?.type === "email_notify" ? (cfg.subject ?? "") : "");
  const [replyTo, setReplyTo] = useState(cfg?.type === "email_notify" ? (cfg.replyToFieldId ?? "") : "");
  // Frequency seeds from the destination ROW column (DestinationView.frequency),
  // never from config — a config-seeded form would silently reset hourly → immediate.
  const [frequency, setFrequency] = useState<"immediate" | "hourly" | "daily">(initial?.frequency ?? "immediate");
  // auto_reply
  const [emailFieldId, setEmailFieldId] = useState(cfg?.type === "auto_reply" ? cfg.emailFieldId : (emailFields[0]?.id ?? ""));
  const [includeAnswers, setIncludeAnswers] = useState(cfg?.type === "auto_reply" ? cfg.includeAnswers : false);
  const [includeRightsLink, setIncludeRightsLink] = useState(cfg?.type === "auto_reply" ? cfg.includeRightsLink : false);
  // webhook
  const [url, setUrl] = useState(cfg?.type === "webhook" ? cfg.url : "");
  const [events, setEvents] = useState<string[]>(cfg?.type === "webhook" ? cfg.events : ["response.submitted"]);
  const [profile, setProfile] = useState<"den" | "standard">(cfg?.type === "webhook" ? cfg.profile : "standard");
  // fennec
  // A new destination starts from the form's own fields (email, name, company, phone...), which the person can change.
  const [mapping, setMapping] = useState<Record<string, string>>(cfg?.type === "fennec" ? cfg.mapping : () => defaultFennecMapping(mappableFields));

  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  // Cmd/Ctrl+Enter saves, from the header and body fields as well as the URL.
  const onChordKeyDown = useChordFormSubmit(!pending);

  function setMappingFor(lead: string, fieldKey: string) {
    setMapping((current) => {
      const next = { ...current };
      if (fieldKey === "") delete next[lead];
      else next[lead] = fieldKey;
      return next;
    });
  }

  /** Always the complete desired state — the service replaces, it never patches. */
  function buildInput(): DestinationInput | { clientError: string } {
    switch (type) {
      case "email_notify": {
        const addrs = to.split("\n").map((line) => line.trim()).filter(Boolean);
        if (addrs.length === 0) return { clientError: "Add at least one address." };
        return {
          type,
          to: addrs,
          ...(subject.trim() === "" ? {} : { subject: subject.trim() }),
          ...(replyTo === "" ? {} : { replyToFieldId: replyTo }),
          frequency,
        };
      }
      case "auto_reply":
        if (emailFieldId === "") return { clientError: "Choose an email field." };
        return { type, emailFieldId, includeAnswers, includeRightsLink };
      case "webhook":
        if (url.trim() === "") return { clientError: "Enter a URL." };
        if (events.length === 0) return { clientError: "Choose at least one event." };
        return { type, url: url.trim(), events, profile };
      case "fennec":
        return { type, mapping };
    }
  }

  function save() {
    const built = buildInput();
    if ("clientError" in built) {
      setError(built.clientError);
      return;
    }
    setError(undefined);
    startTransition(async () => {
      try {
        const result = await submit(built);
        if (result.error) {
          setError(result.error);
          toastError("Could not save the destination", result.error);
          return;
        }
        onOpenChange(false);
      } catch (err) {
        if (isRedirect(err)) throw err;
        setError("The destination could not be saved. Try again.");
        toastError("Could not save the destination", err);
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle>
          {initial ? `Edit ${DIALOG_NOUN[type]}` : `Add ${DIALOG_NOUN[type]}`}
        </DialogTitle>
        <DialogDescription>{DIALOG_HINT[type]}</DialogDescription>

        <form
          onKeyDown={onChordKeyDown}
          className="mt-4 grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          {type === "email_notify" ? (
            <>
              <Field label="To" hint="One address per line, up to 10.">
                <Textarea
                  value={to}
                  placeholder="team@example.com"
                  spellCheck={false}
                  onValueChange={(next) => {
                    setTo(next);
                    setError(undefined);
                  }}
                />
              </Field>
              <Field label="Subject" hint="Leave empty for the default subject.">
                <Input value={subject} onValueChange={setSubject} />
              </Field>
              <Field label="Reply-To" hint="Replies go to the respondent's answer to this email field.">
                <Select value={replyTo} onChange={(event) => setReplyTo(event.target.value)}>
                  <option value="">None</option>
                  {emailFields.map((field) => (
                    <option key={field.id} value={field.id}>{field.label}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Frequency">
                <Select
                  value={frequency}
                  onChange={(event) => setFrequency(event.target.value as "immediate" | "hourly" | "daily")}
                >
                  <option value="immediate">Immediate</option>
                  <option value="hourly">Hourly digest</option>
                  <option value="daily">Daily digest</option>
                </Select>
              </Field>
            </>
          ) : null}

          {type === "auto_reply" ? (
            <>
              <Field label="Email field" hint={emailFields.length === 0 ? "Add an email field to the form first." : undefined}>
                <Select
                  value={emailFieldId}
                  onChange={(event) => {
                    setEmailFieldId(event.target.value);
                    setError(undefined);
                  }}
                >
                  {emailFields.map((field) => (
                    <option key={field.id} value={field.id}>{field.label}</option>
                  ))}
                </Select>
              </Field>
              <div className="grid gap-2">
                <Checkbox
                  label="Include answers"
                  checked={includeAnswers}
                  aria-describedby="auto-reply-warning"
                  onCheckedChange={setIncludeAnswers}
                />
                <Checkbox
                  label="Include rights link"
                  checked={includeRightsLink}
                  aria-describedby="auto-reply-warning"
                  onCheckedChange={setIncludeRightsLink}
                />
                <Alert id="auto-reply-warning" tone="warning" size="sm">{AUTO_REPLY_WARNING}</Alert>
              </div>
            </>
          ) : null}

          {type === "webhook" ? (
            <>
              <Field
                label="URL"
                hint={privateAddress(url)
                  ? "This address is on your own machine or a private network. Pampas only delivers to public addresses, so deliveries and tests to it are refused unless your server is set up to allow private addresses."
                  : undefined}
              >
                <Input
                  type="url"
                  spellCheck={false}
                  value={url}
                  placeholder="https://example.com/hooks/pampas"
                  onValueChange={(next) => {
                    setUrl(next);
                    setError(undefined);
                  }}
                />
              </Field>
              <CheckboxGroup
                legend="Events"
                value={events}
                onValueChange={(next) => {
                  setEvents(next);
                  setError(undefined);
                }}
                options={WEBHOOK_EVENTS.map(([event, words]) => ({ value: event, label: words, description: <code className="fx-code">{event}</code> }))}
              />
              <Field
                label="How requests are signed"
                hint="Your receiver checks the signature with the secret shown once after saving. Keep the recommended choice unless your receiver signs the body alone."
              >
                <Select value={profile} onChange={(event) => setProfile(event.target.value as "den" | "standard")}>
                  <option value="standard">Timestamp and body (recommended)</option>
                  <option value="den">Body only</option>
                </Select>
              </Field>
            </>
          ) : null}

          {type === "fennec" ? (
            <div className="grid gap-3">
              <p className="fx-settings-hint">Unmapped answers are appended to the lead&apos;s message.</p>
              <div className="grid gap-3 sm:grid-cols-2">
                {FENNEC_LEAD_FIELDS.map((lead) => (
                  <Field key={lead} label={FENNEC_LEAD_LABELS[lead] ?? lead.charAt(0).toUpperCase() + lead.slice(1)}>
                    <Select value={mapping[lead] ?? ""} onChange={(event) => setMappingFor(lead, event.target.value)}>
                      <option value="">Not mapped</option>
                      {mappableFields.map((field) => (
                        <option key={field.key} value={field.key}>{field.label}</option>
                      ))}
                    </Select>
                  </Field>
                ))}
              </div>
            </div>
          ) : null}

          {error ? <Alert tone="danger" size="sm" live="assertive">{error}</Alert> : null}

          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="secondary">Cancel</Button>
            </DialogClose>
            <Button
              type="submit"
              variant="primary"
              disabled={pending}
              aria-keyshortcuts={SUBMIT_CHORD_ARIA}
            >
              {initial ? "Save changes" : "Create destination"}
              {!pending && <SubmitChordHint className="fx-kbd" />}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
