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
import { SechuraFields, type SechuraValue } from "./SechuraFields";
import {
  SubmitChordHint,
  SUBMIT_CHORD_ARIA,
  useChordFormSubmit,
} from "@/packages/brand/react/submit-chord";

export type DestinationType =
  | "email_notify"
  | "auto_reply"
  | "webhook"
  | "fennec"
  | "growth"
  | "growth_survey"
  | "sechura"
  ;

/** Webhook config carries no `secretEnc`: the encrypted secret never crosses the RSC boundary. */
export type DestinationConfigView =
  | { type: "email_notify"; to: string[]; subject?: string; replyToFieldId?: string }
  | { type: "auto_reply"; emailFieldId: string; includeAnswers: boolean; includeRightsLink: boolean }
  | { type: "webhook"; url: string; events: string[]; profile: "den" | "standard" }
  | { type: "fennec"; mapping: Record<string, string>; onlyWhenAsked?: boolean }
  | { type: "growth"; growthFormKey: string; emailFieldId: string; consentFieldId: string; mapping?: GrowthMapping }
  | { type: "growth_survey"; growthSurveyKey: string }
  | { type: "sechura"; boardId: string; boardName: string; titleFieldKey?: string; mapping: Record<string, string> }
  ;

/** Which of the form's fields a Growth sign-up's first name, last name and company come from, by field id. */
export type GrowthMapping = { first_name?: string; last_name?: string; company?: string };

export type DestinationView = {
  id: string;
  type: DestinationType;
  enabled: boolean;
  disabledReason: string | null;
  /** From the destinations ROW column — the digest sweep reads it there, never config. */
  frequency: "immediate" | "hourly" | "daily";
  delivered24h: number;
  failed24h: number;
  /** Held back by this server although the destination is on. */
  notSent24h: number;
  /** Why nothing it is given goes out now although it is on, in words. */
  blocked?: string;
  config: DestinationConfigView;
};

/** What the dialog submits — the service's FULL-REPLACEMENT input shape. */
export type DestinationInput =
  | { type: "email_notify"; to: string[]; subject?: string; replyToFieldId?: string; frequency: "immediate" | "hourly" | "daily" }
  | { type: "auto_reply"; emailFieldId: string; includeAnswers: boolean; includeRightsLink: boolean }
  | { type: "webhook"; url: string; events: string[]; profile: "den" | "standard" }
  | { type: "fennec"; mapping: Record<string, string> }
  | { type: "growth"; growthFormKey: string; emailFieldId: string; consentFieldId: string; mapping?: GrowthMapping }
  | { type: "growth_survey"; growthSurveyKey: string }
  | { type: "sechura"; boardId: string; titleFieldKey?: string; mapping: Record<string, string> }
  ;

/** A Growth form a destination may name (Growth's forms of kind pampas), and the form's fields by id. */
export type GrowthFormOption = { key: string; name: string; topics: string[] };
/** A Growth survey a destination may name (Growth's surveys of kind pampas), and the Pampas form it is paired with. */
export type GrowthSurveyOption = { key: string; name: string; paired_with: string | null };
export type FieldOption = { id: string; label: string; type: string };

export type EmailFieldOption = { id: string; label: string };
export type MappableField = { key: string; label: string; type?: string };

export const TYPE_LABELS: Record<DestinationType, string> = {
  email_notify: "Email notification",
  auto_reply: "Auto-reply",
  webhook: "Webhook",
  fennec: "Customers",
  growth: "Marketing",
  growth_survey: "Marketing survey",
  sechura: "Work",
};

const DIALOG_NOUN: Record<DestinationType, string> = {
  email_notify: "email notification",
  auto_reply: "auto-reply",
  webhook: "webhook",
  fennec: "destination in Customers",
  growth: "destination in Marketing",
  growth_survey: "Marketing survey destination",
  sechura: "destination in Work",
};

const DIALOG_HINT: Record<DestinationType, string> = {
  email_notify: "Send each response, or a digest, to your team.",
  auto_reply: "Email the respondent a confirmation at the address they entered.",
  webhook: "Each response is sent to this address, signed so you can check it came from us.",
  fennec: "Create a lead in Customers from each response.",
  growth: "Sign each person who ticks the agreement up in Marketing, with the words they agreed to. The address is confirmed by email first.",
  growth_survey: "Make this form a longer survey in Marketing: each response becomes an answer there, joined to a person only by Marketing's own email link or an address proven by a code. Files and signatures stay here.",
  sechura: "Make a record on a board in Work from each response, with its files and a link back to the response.",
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

export function DestinationDialog({
  open,
  onOpenChange,
  type,
  initial,
  emailFields,
  mappableFields,
  growthForms = [],
  growthSurveys = [],
  fields = [],
  submit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  type: DestinationType;
  /** Edit mode when present. */
  initial?: DestinationView;
  emailFields: EmailFieldOption[];
  mappableFields: MappableField[];
  /** The Growth forms the destination may name (asked of Growth while the link is on). */
  growthForms?: GrowthFormOption[];
  /** The Growth surveys a growth_survey destination may name (asked of Growth while the link is on). */
  growthSurveys?: GrowthSurveyOption[];
  /** The form's answer fields, by id: the agreement and the mapped names. */
  fields?: FieldOption[];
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
  // A webhook made before one way of signing was settled on keeps its own: its receiver checks for it.
  const profile = cfg?.type === "webhook" ? cfg.profile : "standard";
  // fennec
  // A new destination starts from the form's own fields (email, name, company, phone...), which the person can change.
  const [mapping, setMapping] = useState<Record<string, string>>(cfg?.type === "fennec" ? cfg.mapping : () => defaultFennecMapping(mappableFields));

  // growth
  const yesNo = fields.filter((f) => f.type === "yes_no");
  const [growthFormKey, setGrowthFormKey] = useState(cfg?.type === "growth" ? cfg.growthFormKey : (growthForms[0]?.key ?? ""));
  const [growthEmail, setGrowthEmail] = useState(cfg?.type === "growth" ? cfg.emailFieldId : (emailFields[0]?.id ?? ""));
  const [consentFieldId, setConsentFieldId] = useState(cfg?.type === "growth" ? cfg.consentFieldId : (yesNo[0]?.id ?? ""));
  const [growthMapping, setGrowthMapping] = useState<GrowthMapping>(cfg?.type === "growth" ? (cfg.mapping ?? {}) : {});
  // growth_survey
  const [growthSurveyKey, setGrowthSurveyKey] = useState(cfg?.type === "growth_survey" ? cfg.growthSurveyKey : (growthSurveys.find((s) => !s.paired_with)?.key ?? growthSurveys[0]?.key ?? ""));

  // sechura: the board is asked of Sechura by the part itself, as the person at the screen (./SechuraFields.tsx).
  const [sechura, setSechura] = useState<SechuraValue>(cfg?.type === "sechura"
    ? { boardId: cfg.boardId, titleFieldKey: cfg.titleFieldKey, mapping: cfg.mapping }
    : { boardId: "", mapping: {}, problem: "Choose a board." });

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
      case "growth": {
        if (growthFormKey === "") return { clientError: "Choose the form in Marketing." };
        if (growthEmail === "") return { clientError: "Choose an email field." };
        if (consentFieldId === "") return { clientError: "Choose the agreement: a yes or no field." };
        const named = Object.fromEntries(Object.entries(growthMapping).filter(([, v]) => v)) as GrowthMapping;
        return { type, growthFormKey, emailFieldId: growthEmail, consentFieldId, ...(Object.keys(named).length ? { mapping: named } : {}) };
      }
      case "growth_survey":
        if (growthSurveyKey === "") return { clientError: "Choose the survey in Marketing." };
        return { type, growthSurveyKey };
      case "sechura":
        if (sechura.problem) return { clientError: sechura.problem };
        return { type, boardId: sechura.boardId, ...(sechura.titleFieldKey ? { titleFieldKey: sechura.titleFieldKey } : {}), mapping: sechura.mapping };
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
                  ? "This address is on your own machine or a private network. Responses are only delivered to public addresses, so deliveries and tests to it are refused unless your server is set up to allow private addresses."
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

          {type === "growth" ? (
            <div className="grid gap-3">
              <Field label="Form in Marketing" hint={growthForms.length === 0 ? "Marketing has no connected form yet: connect one there, under Forms." : "Its topics are what each person signs up to."}>
                <Select value={growthFormKey} onChange={(event) => setGrowthFormKey(event.target.value)}>
                  {growthForms.map((f) => (
                    <option key={f.key} value={f.key}>{f.topics.length ? `${f.name} (${f.topics.join(", ")})` : f.name}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Email field" hint={emailFields.length === 0 ? "Add an email field to the form first." : undefined}>
                <Select value={growthEmail} onChange={(event) => setGrowthEmail(event.target.value)}>
                  {emailFields.map((field) => (
                    <option key={field.id} value={field.id}>{field.label}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Agreement" hint={yesNo.length === 0 ? "Add a yes or no field to the form first: its words are what the person agrees to." : "A yes or no field. Only a yes signs the person up; its words are kept as what they agreed to."}>
                <Select value={consentFieldId} onChange={(event) => setConsentFieldId(event.target.value)}>
                  {yesNo.map((field) => (
                    <option key={field.id} value={field.id}>{field.label}</option>
                  ))}
                </Select>
              </Field>
              <div className="grid gap-3 sm:grid-cols-3">
                {(["first_name", "last_name", "company"] as const).map((name) => (
                  <Field key={name} label={name === "first_name" ? "First name" : name === "last_name" ? "Surname" : "Company"} optional>
                    <Select value={growthMapping[name] ?? ""} onChange={(event) => setGrowthMapping((m) => ({ ...m, [name]: event.target.value || undefined }))}>
                      <option value="">Not mapped</option>
                      {fields.filter((f) => f.type !== "yes_no").map((field) => (
                        <option key={field.id} value={field.id}>{field.label}</option>
                      ))}
                    </Select>
                  </Field>
                ))}
              </div>
            </div>
          ) : null}

          {type === "growth_survey" ? (
            <div className="grid gap-3">
              <Field label="Survey in Marketing" hint={growthSurveys.length === 0 ? "Marketing has no survey of this kind yet: make a longer survey there, under Surveys." : "Each response becomes an answer to it, with this form's questions."}>
                <Select value={growthSurveyKey} onChange={(event) => setGrowthSurveyKey(event.target.value)}>
                  {growthSurveys.map((s) => (
                    <option key={s.key} value={s.key}>{s.paired_with ? `${s.name} (another form)` : s.name}</option>
                  ))}
                </Select>
              </Field>
              <p className="fx-settings-hint">File uploads and signatures are never sent to Marketing.</p>
            </div>
          ) : null}
          {type === "sechura" ? (
            <SechuraFields
              value={sechura}
              onChange={(next) => {
                setSechura(next);
                setError(undefined);
              }}
              questions={mappableFields}
              saved={cfg?.type === "sechura" ? { boardId: cfg.boardId, boardName: cfg.boardName } : undefined}
            />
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
