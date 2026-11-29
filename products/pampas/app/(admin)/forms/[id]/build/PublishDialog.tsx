"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  Asterisk,
  ListMinus,
  ListPlus,
  Minus,
  Plus,
  RefreshCw,
  Send,
  type LucideIcon,
} from "lucide-react";
import type { FieldType, FormDefinition, Issue } from "@codefoxai/pampas-core";
import { CardBody, SubHead } from "@/packages/brand/react/Card";
import { Button, Card, Label, Select } from "@/packages/brand/react/controls";
import { RadioGroup } from "@/packages/brand/react/Choice";
import { Alert } from "@/packages/brand/react/Notice";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from "@/packages/brand/react/Dialog";
import { Input } from "@/components/ui/input";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import type { DefinitionDiff } from "@/lib/builder/diff";
import type { Selection } from "@/lib/builder/types";
import { FIELD_NAMES } from "./Palette";
import { issuePlace, selectionForIssue } from "./Inspector";
import { issueText } from "./inspector/issues";

type PublishPreview = {
  ok: true;
  changed: boolean;
  diff: DefinitionDiff;
  liveWithdrawn: boolean;
  draftsInFlight: number;
  nextVersion: number;
  warnings: Array<"privacy_url_missing">;
  /** The draft revision this preview reviewed; confirm sends it back. */
  revision: number;
};

export type RefreshedBuilderSnapshot = {
  definition: FormDefinition;
  revision: number;
  status: string;
  keysLocked: boolean;
  publishedVersionNumber: number | null;
  retention: RetentionSetting | null;
};

type RetentionSetting = { responseDays: number | null; fileDays?: number | null };
type RetentionOption = "30" | "90" | "365" | "custom" | "keep";

const RETENTION_OPTIONS: { value: RetentionOption; label: string }[] = [
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "365 days" },
  { value: "custom", label: "Custom…" },
  { value: "keep", label: "Keep indefinitely (you must justify this in your privacy notice)" },
];

type RetentionFormState = {
  option: RetentionOption;
  customDays: string;
  fileOption: "same" | "custom";
  fileDays: string;
};

/** The stored choice pre-selects itself; a form without one pre-selects 365 (§10). */
function deriveRetentionState(retention: RetentionSetting | null): RetentionFormState {
  if (retention === null) return { option: "365", customDays: "", fileOption: "same", fileDays: "" };
  const fileOption = typeof retention.fileDays === "number" ? "custom" as const : "same" as const;
  const fileDays = typeof retention.fileDays === "number" ? String(retention.fileDays) : "";
  if (retention.responseDays === null) return { option: "keep", customDays: "", fileOption, fileDays };
  const preset = String(retention.responseDays);
  if (preset === "30" || preset === "90" || preset === "365") {
    return { option: preset, customDays: "", fileOption, fileDays };
  }
  return { option: "custom", customDays: preset, fileOption, fileDays };
}

function parseDays(raw: string, max: number): number | null {
  if (raw.trim() === "") return null;
  const days = Number(raw);
  return Number.isInteger(days) && days >= 1 && days <= max ? days : null;
}

/** The publish payload for the current picks — null while a custom input is invalid. */
function retentionPayload(state: RetentionFormState): RetentionSetting | null {
  if (state.option === "keep") return { responseDays: null };
  const responseDays = state.option === "custom" ? parseDays(state.customDays, 3650) : Number(state.option);
  if (responseDays === null) return null;
  if (state.fileOption === "same") return { responseDays };
  const fileDays = parseDays(state.fileDays, responseDays);
  return fileDays === null ? null : { responseDays, fileDays };
}

function DiffGroup({
  icon: Icon,
  title,
  children,
}: {
  icon: LucideIcon;
  title: string;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardBody size="sm">
        <SubHead className="flex items-center gap-2">
          <Icon aria-hidden="true" className="size-4 text-muted" />
          {title}
        </SubHead>
        <div className="mt-1 space-y-1 break-words text-sm text-muted">{children}</div>
      </CardBody>
    </Card>
  );
}

/** The type in the inspector's words ("Long text"), not its id. */
function typeName(type: string): string {
  return FIELD_NAMES[type as FieldType] ?? type;
}

/** Piping that names a question, hidden field or variable the form no longer has. */
export function brokenPipes(definition: FormDefinition): string[] {
  const known = {
    field: new Set(definition.fields.map((field) => field.key)),
    hidden: new Set(definition.hiddenFields),
    var: new Set(definition.variables.map((variable) => variable.name)),
  };
  const tokens = JSON.stringify(definition).matchAll(/@\{(field|hidden|var)\.([a-z][a-z0-9_]*)/g);
  return [...new Set(
    [...tokens]
      .filter(([, kind, key]) => !known[kind as keyof typeof known].has(key))
      .map(([, kind, key]) => `@{${kind}.${key}}`),
  )];
}

/** The dialog's retention pick against the stored one: a different pick is a change worth publishing. */
function sameRetention(choice: RetentionSetting | null, stored: RetentionSetting | null): boolean {
  return choice !== null && stored !== null
    && choice.responseDays === stored.responseDays && choice.fileDays === stored.fileDays;
}

function DiffSummary({ diff, changed, currentVersion, withdrawnNote }: { diff: DefinitionDiff; changed: boolean; currentVersion: number | null; withdrawnNote: string | null }) {
  const empty = diff.fieldsAdded.length === 0
    && diff.fieldsRemoved.length === 0
    && diff.fieldsRetyped.length === 0
    && diff.requiredToggled.length === 0
    && diff.optionsAdded.length === 0
    && diff.optionsRemoved.length === 0
    && diff.rulesAdded === 0
    && diff.rulesRemoved === 0;
  if (empty) {
    return (
      <Alert tone="plain" size="sm" live="off">
        {withdrawnNote ?? (changed ? "Wording, design or settings changed." : `Nothing has changed since v${currentVersion}.`)}
      </Alert>
    );
  }

  // A first publish lists every field and option, so the dialog leads with counts and keeps the lists folded.
  const counts = [
    [diff.fieldsAdded.length, "question added", "questions added"],
    [diff.fieldsRemoved.length, "question removed", "questions removed"],
    [diff.fieldsRetyped.length, "question type changed", "question types changed"],
    [diff.requiredToggled.length, "required setting changed", "required settings changed"],
    [diff.optionsAdded.length, "option added", "options added"],
    [diff.optionsRemoved.length, "option removed", "options removed"],
    [diff.rulesAdded, "rule added", "rules added"],
    [diff.rulesRemoved, "rule removed", "rules removed"],
  ] as const;

  return (
    <details className="rounded-md border border-border p-3">
      <summary className="cursor-pointer text-sm text-fg">
        {counts.filter(([n]) => n > 0).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`).join(", ")}
        <span className="text-muted"> · Show details</span>
      </summary>
    <div className="mt-3 grid gap-2 sm:grid-cols-2">
      {diff.fieldsAdded.length ? (
        <DiffGroup icon={Plus} title={`Questions added (${diff.fieldsAdded.length})`}>
          {diff.fieldsAdded.map((field) => (
            <p key={field.id}>{field.label} <span className="break-all font-mono text-xs">{field.key}</span> · {typeName(field.type)}</p>
          ))}
        </DiffGroup>
      ) : null}
      {diff.fieldsRemoved.length ? (
        <DiffGroup icon={Minus} title={`Questions removed (${diff.fieldsRemoved.length})`}>
          {diff.fieldsRemoved.map((field) => (
            <p key={field.id}>{field.label} <span className="break-all font-mono text-xs">{field.key}</span> · {typeName(field.type)}</p>
          ))}
        </DiffGroup>
      ) : null}
      {diff.fieldsRetyped.length ? (
        <DiffGroup icon={RefreshCw} title={`Question type changed (${diff.fieldsRetyped.length})`}>
          {diff.fieldsRetyped.map((field) => (
            <p key={field.id}><span className="break-all font-mono text-xs">{field.key}</span> · {typeName(field.from)} → {typeName(field.to)}</p>
          ))}
        </DiffGroup>
      ) : null}
      {diff.requiredToggled.length ? (
        <DiffGroup icon={Asterisk} title={`Required changed (${diff.requiredToggled.length})`}>
          {diff.requiredToggled.map((field) => (
            <p key={field.id}><span className="break-all font-mono text-xs">{field.key}</span> · {field.required ? "now required" : "no longer required"}</p>
          ))}
        </DiffGroup>
      ) : null}
      {diff.optionsAdded.length ? (
        <DiffGroup icon={ListPlus} title={`Options added (${diff.optionsAdded.length})`}>
          {diff.optionsAdded.map((option, index) => (
            <p key={`${option.fieldKey}:${option.label}:${index}`}><span className="break-all font-mono text-xs">{option.fieldKey}</span> · {option.label}</p>
          ))}
        </DiffGroup>
      ) : null}
      {diff.optionsRemoved.length ? (
        <DiffGroup icon={ListMinus} title={`Options removed (${diff.optionsRemoved.length})`}>
          {diff.optionsRemoved.map((option, index) => (
            <p key={`${option.fieldKey}:${option.label}:${index}`}><span className="break-all font-mono text-xs">{option.fieldKey}</span> · {option.label}</p>
          ))}
        </DiffGroup>
      ) : null}
    </div>
    </details>
  );
}

function RetentionSection({
  state,
  onChange,
}: {
  state: RetentionFormState;
  onChange: (state: RetentionFormState) => void;
}) {
  const maxFileDays = state.option === "custom"
    ? parseDays(state.customDays, 3650) ?? 3650
    : Number(state.option) || 3650;
  return (
    <section className="mt-4 rounded-md border border-border p-3">
      <h3 id="publish-retention-heading" className="font-heading text-sm font-semibold text-fg">Retention</h3>
      <p className="mt-1 text-sm text-muted">How long responses are kept before automatic deletion.</p>
      <RadioGroup
        aria-labelledby="publish-retention-heading"
        className="mt-2"
        name="publish-retention"
        value={state.option}
        onValueChange={(option) => onChange({ ...state, option: option as RetentionOption })}
        options={RETENTION_OPTIONS}
      />
      {state.option === "custom" ? (
        <div className="mt-2 flex items-center gap-2">
          <Label htmlFor="publish-retention-days" className="font-normal">Days</Label>
          <Input
            id="publish-retention-days"
            type="number"
            inputMode="numeric"
            min={1}
            max={3650}
            value={state.customDays}
            aria-describedby="publish-retention-days-help"
            className="w-28"
            onChange={(event) => onChange({ ...state, customDays: event.target.value })}
          />
          <p id="publish-retention-days-help" className="text-xs text-muted">Between 1 and 3650.</p>
        </div>
      ) : null}
      {state.option !== "keep" ? (
        <div className="mt-3 space-y-1.5">
          <Label htmlFor="publish-file-retention">File retention</Label>
          <Select
            id="publish-file-retention"
            value={state.fileOption}
            className="w-56"
            onChange={(event) =>
              onChange({ ...state, fileOption: event.target.value === "custom" ? "custom" : "same" })}
          >
            <option value="same">Same as responses</option>
            <option value="custom">Custom…</option>
          </Select>
          {state.fileOption === "custom" ? (
            <div className="flex items-center gap-2">
              <Label htmlFor="publish-file-retention-days" className="font-normal">File days</Label>
              <Input
                id="publish-file-retention-days"
                type="number"
                inputMode="numeric"
                min={1}
                max={maxFileDays}
                value={state.fileDays}
                aria-describedby="publish-file-retention-days-help"
                className="w-28"
                onChange={(event) => onChange({ ...state, fileDays: event.target.value })}
              />
              <p id="publish-file-retention-days-help" className="text-xs text-muted">
                Between 1 and {maxFileDays}. Files are never kept longer than responses.
              </p>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export function PublishDialog({
  formId,
  definition,
  retention,
  currentVersion,
  disabled,
  select,
  onPublished,
  onSnapshot,
}: {
  formId: string;
  definition: FormDefinition;
  retention: RetentionSetting | null;
  currentVersion: number | null;
  disabled: boolean;
  select: (selection: Selection) => void;
  onPublished: (number: number) => void;
  onSnapshot: (snapshot: RefreshedBuilderSnapshot) => void;
}) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<PublishPreview | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const [retentionState, setRetentionState] = useState<RetentionFormState>(() => deriveRetentionState(retention));
  const retentionChoice = retentionPayload(retentionState);
  // A first publish is always allowed; a republish needs the definition or the retention to differ.
  const unchanged = preview !== null && currentVersion !== null && preview.changed === false
    && sameRetention(retentionChoice, retention);
  // A blank label publishes as a question with no words, only "Optional"; named by place since it has no label.
  const unlabeled = definition.fields.flatMap((field) => {
    if (field.label?.trim()) return [];
    const page = definition.pages.findIndex((item) => item.id === field.pageId);
    const position = definition.fields.filter((item) => item.pageId === field.pageId).indexOf(field);
    return [{ field, name: `Page ${page + 1}, field ${position + 1}` }];
  });
  // The server's check allows a blank label, so the list of issues to fix adds it here.
  const shownIssues: Issue[] = issues.length
    ? [...issues, ...unlabeled.map(({ field }) => ({
        path: `fields.${definition.fields.indexOf(field)}.label`,
        code: "label_required",
        message: "question has no label",
      }))]
    : [];

  const missingPipes = brokenPipes(definition);
  const emptyPages = definition.pages.flatMap((page, index) => (
    definition.fields.some((field) => field.pageId === page.id)
      ? []
      : [{ page, name: page.title?.trim() || `Page ${index + 1}` }]
  ));

  async function validate() {
    setBusy(true);
    setPreview(null);
    setIssues([]);
    try {
      const response = await fetch(`/api/admin/forms/${formId}/publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "validate" }),
      });
      // The Response itself: toastError words its status.
      if (!response.ok) throw response;
      const result = await response.json() as PublishPreview | { issues: Issue[] };
      if ("issues" in result) setIssues(result.issues);
      else setPreview(result);
    } catch (error) {
      toastError("Could not check the form before publishing", error);
      setOpen(false);
    } finally {
      setBusy(false);
    }
  }

  function changeOpen(next: boolean) {
    setOpen(next);
    if (next) {
      setRetentionState(deriveRetentionState(retention));
      void validate();
    }
  }

  async function confirmPublish() {
    if (retentionChoice === null) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/admin/forms/${formId}/publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "publish", retention: retentionChoice, revision: preview?.revision }),
      });
      // A 500 may not be JSON; its status still says what happened.
      const result = await response.json().catch(() => ({})) as { number?: number; issues?: Issue[]; code?: string; message?: string };
      if (response.status === 409 && result.code === "draft_changed") {
        // Nothing was published: say so, then review the draft as it is now.
        toast(result.message ?? "The form changed since you reviewed it. Review it again.", { tone: "danger" });
        await validate();
        return;
      }
      if (response.status === 422 && result.issues) {
        setPreview(null);
        setIssues(result.issues);
        return;
      }
      if (!response.ok) throw response;
      if (typeof result.number !== "number") throw new Error("The server did not confirm the new version.");
      onPublished(result.number);
      // Publishing is what puts the form in front of respondents: say it worked.
      toast(`Published v${result.number}`, {
        tone: "success",
        description: "Your form is live. Share its link so people can fill it in.",
        action: { label: "Share", onClick: () => router.push(`/forms/${formId}/share`) },
      });
      setOpen(false);
      // The shell's status chip and the Versions badge come from the form's layout, which a fetch never re-reads.
      router.refresh();
    } catch (error) {
      toastError("Could not publish the form", error);
      return;
    } finally {
      setBusy(false);
    }
    // Published by here: a failed re-read must not say the publish failed (a second Publish makes another version).
    try {
      const snapshotResponse = await fetch(`/api/admin/forms/${formId}/definition`, {
        cache: "no-store",
      });
      if (!snapshotResponse.ok) throw snapshotResponse;
      onSnapshot(await snapshotResponse.json() as RefreshedBuilderSnapshot);
    } catch (error) {
      toastError("Published, but the builder could not refresh. Reload the page.", error);
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="primary"
          disabled={disabled}
          title={disabled ? "Wait for your changes to finish saving" : undefined}
        >
          <Send aria-hidden="true" />
          Publish
        </Button>
      </DialogTrigger>
      <DialogContent size="lg">
        <DialogTitle>{issues.length ? "Fix these issues first" : preview ? `Publish v${preview.nextVersion}` : "Checking the form"}</DialogTitle>
        <DialogDescription className="mt-1">
          {issues.length
            ? "Select an issue to go to it."
            : preview
              ? "Check what changed. Once published, this version cannot be edited."
              : "Checking your saved changes against the live version."}
        </DialogDescription>

        {/* The body scrolls on its own so Cancel and Confirm stay in view however long the change list is. */}
        <div className="-mx-1 mt-4 max-h-[60dvh] overflow-y-auto px-1">
          {busy && !preview && issues.length === 0 ? <p role="status" className="text-sm text-muted">Checking…</p> : null}
          {issues.length ? (
            <div className="space-y-1">
              {shownIssues.map((issue, index) => (
                <Button
                  key={`${issue.path}:${issue.code}:${index}`}
                  type="button"
                  variant="ghost"
                  className="h-auto w-full justify-start whitespace-normal px-2 py-1.5 text-left text-sm"
                  onClick={() => {
                    select(selectionForIssue(issue.path, definition));
                    setOpen(false);
                  }}
                >
                  <span><span className="font-medium">{issuePlace(issue.path, definition)}</span>: {issueText(issue)}</span>
                </Button>
              ))}
            </div>
          ) : null}
          {preview ? (
            <>
              <DiffSummary
                diff={preview.diff}
                changed={!unchanged}
                currentVersion={currentVersion}
                withdrawnNote={preview.liveWithdrawn ? `v${currentVersion} was withdrawn, so the form takes no answers. Publishing v${preview.nextVersion} opens it again.` : null}
              />
              {currentVersion === null ? (
                <p className="mt-3 text-sm text-muted">This is the first published version.</p>
              ) : preview.draftsInFlight > 0 ? (
                <p className="mt-3 text-sm text-muted">
                  {preview.draftsInFlight} {preview.draftsInFlight === 1 ? "person has" : "people have"} started
                  this form and not sent it yet. They finish on v{currentVersion}; everyone else gets v{preview.nextVersion}.
                </p>
              ) : null}
              {unlabeled.length ? (
                <Alert tone="danger" size="sm" className="mt-3">
                  <p>Give every question a label before publishing.</p>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {unlabeled.map(({ field, name }) => (
                      <Button
                        key={field.id}
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          select({ kind: "field", fieldId: field.id });
                          setOpen(false);
                        }}
                      >
                        {name}
                      </Button>
                    ))}
                  </div>
                </Alert>
              ) : null}
              {missingPipes.length ? (
                <Alert tone="warning" size="sm" className="mt-3">
                  Some text shows an answer from a question, hidden field or variable that no longer
                  exists, so respondents will see the fallback instead: {missingPipes.join(", ")}. Check the
                  question labels, the welcome and thank-you screens and the closed message.
                </Alert>
              ) : null}
              {emptyPages.length ? (
                <Alert tone="warning" size="sm" className="mt-3">
                  <p>
                    {emptyPages.length === 1 ? "This page has" : "These pages have"} no questions, so
                    respondents will see an empty page. You can still publish.
                  </p>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {emptyPages.map(({ page, name }) => (
                      <Button
                        key={page.id}
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          select({ kind: "page", pageId: page.id });
                          setOpen(false);
                        }}
                      >
                        {name}
                      </Button>
                    ))}
                  </div>
                </Alert>
              ) : null}
              {preview.warnings?.includes("privacy_url_missing") ? (
                <Alert tone="warning" size="sm" className="mt-3">
                  This form asks for personal details, such as an email address or phone number, but has no
                  privacy policy link. Respondents will only see the standard privacy notice. Add the link
                  under Privacy in the Form tab of the inspector.
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="mt-2"
                    onClick={() => {
                      select({ kind: "form" });
                      setOpen(false);
                    }}
                  >
                    Add a privacy policy link
                  </Button>
                </Alert>
              ) : null}
              <RetentionSection state={retentionState} onChange={setRetentionState} />
            </>
          ) : null}
        </div>

        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="secondary">Cancel</Button>
          </DialogClose>
          {issues.length ? (
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void validate()}>
              Check again
            </Button>
          ) : null}
          {preview ? (
            <Button
              type="button"
              variant="primary"
              disabled={busy || retentionChoice === null || unlabeled.length > 0 || unchanged}
              title={unchanged
                ? `Nothing has changed since v${currentVersion}`
                : unlabeled.length
                ? "Give every question a label first"
                : retentionChoice === null ? "Enter a valid number of retention days" : undefined}
              onClick={() => void confirmPublish()}
            >
              {busy ? "Publishing…" : `Confirm v${preview.nextVersion}`}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
