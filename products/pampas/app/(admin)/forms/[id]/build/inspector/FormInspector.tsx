"use client";

import { useEffect, useState, useTransition } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { FormDefinition, Variable } from "@codefoxai/pampas-core";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Fieldset } from "@/packages/brand/react/FormLayout";
import { Alert } from "@/packages/brand/react/Notice";
import { Button, IconButton, Label, Select, Textarea } from "@/packages/brand/react/controls";
import { Input } from "@/components/ui/input";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";
import {
  removeHiddenField,
  removeVariable,
  renameHiddenField,
  renameVariable,
  updateFormMeta,
  updateSettings,
} from "@/lib/builder/commands";
import { findSourceReferences, type SourceKind } from "@/lib/builder/refs";
import type { Command, IssuesByPath } from "@/lib/builder/types";
import { DeleteSourceDialog } from "../DeleteFieldDialog";
import { SwitchRow } from "./FieldInspector";
import {
  InlineIssues,
  issueProps,
  readNumber,
  SLUG_RULE,
  wholeNumberIssue,
  type InspectorIssue,
} from "./issues";
import { useLiveText } from "./live-text";

const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

export type RenameForm = (
  formId: string,
  name: string,
) => Promise<{ error?: string }>;

function KeyEditor({
  id,
  label,
  value,
  issues,
  onCommit,
}: {
  id: string;
  label: string;
  value: string;
  issues: InspectorIssue[];
  onCommit: (value: string) => void;
}) {
  // A name that is not valid yet stays here with its message; the saved one keeps working.
  const { draft, setDraft, flush } = useLiveText(value, onCommit, (next) => KEY_PATTERN.test(next));
  const shown = [...(KEY_PATTERN.test(draft) ? [] : [SLUG_RULE]), ...issues];
  return (
    <div className="min-w-0 flex-1 space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        className="font-mono"
        value={draft}
        pattern="[a-z][a-z0-9_]*"
        {...issueProps(id, shown)}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={flush}
      />
      <InlineIssues inputId={id} issues={shown} />
    </div>
  );
}

function ClosedMessage({
  value,
  onCommit,
}: {
  value?: string;
  onCommit: (value: string | undefined) => void;
}) {
  const { draft, setDraft, flush } = useLiveText(value ?? "", (next) => onCommit(next === "" ? undefined : next));
  return (
    <Textarea
      id="closing-closed-message"
      rows={2}
      value={draft}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={flush}
    />
  );
}

/** The form's privacy policy, linked from the form so respondents can read it. */
function PrivacyLink({
  value,
  issues,
  onCommit,
}: {
  value?: string;
  issues: InspectorIssue[];
  onCommit: (url: string | undefined) => void;
}) {
  // Saved once it reads as an address, so a half-typed URL never blocks the save.
  const { draft, setDraft, flush } = useLiveText(
    value ?? "",
    (next) => onCommit(next.trim() || undefined),
    (next) => next.trim() === "" || URL.canParse(next.trim()),
  );
  return (
    <div className="space-y-1.5">
      <Label htmlFor="privacy-url">Privacy policy link</Label>
      <Input
        id="privacy-url"
        type="url"
        placeholder="https://"
        value={draft}
        {...issueProps("privacy-url", issues)}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={flush}
      />
      <InlineIssues inputId="privacy-url" issues={issues} />
      <p className="text-xs text-muted">Shown on the form for anyone who wants to know how you use their answers.</p>
    </div>
  );
}

/** The browser's time zone, read after hydration so the server's zone never shows. */
function useTimeZone(): string | null {
  const [zone, setZone] = useState<string | null>(null);
  useEffect(() => setZone(Intl.DateTimeFormat().resolvedOptions().timeZone ?? null), []);
  return zone;
}

/** The form's name, renamed on the server as it is typed (one toast, rewritten in place). */
function FormName({
  formId,
  formName,
  renameForm,
  onRenamed,
}: {
  formId: string;
  formName: string;
  renameForm: RenameForm;
  onRenamed: (name: string) => void;
}) {
  const [, startRename] = useTransition();
  // setDraft is stable, so the commit below can put the old name back on a refusal
  const { draft, setDraft, flush } = useLiveText(
    formName,
    (raw) => {
      const name = raw.trim();
      if (name === formName) return;
      startRename(async () => {
        try {
          const result = await renameForm(formId, name);
          if (result.error) {
            setDraft(formName);
            toastError("Could not rename the form", result.error);
            return;
          }
          onRenamed(name);
          toast("Form name saved.", { id: "form-name-saved" });
        } catch (error) {
          if (isRedirect(error)) throw error;
          setDraft(formName);
          toastError("Could not rename the form", error);
        }
      });
    },
    (raw) => raw.trim() !== "",
  );
  return (
    <div className="space-y-1.5">
      <Label htmlFor="form-name">Name</Label>
      <Input
        id="form-name"
        value={draft}
        {...issueProps("form-name", draft.trim() === "" ? ["Give the form a name."] : [])}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={flush}
      />
      <InlineIssues inputId="form-name" issues={draft.trim() === "" ? ["Give the form a name."] : []} />
    </div>
  );
}

function toLocalDateTime(iso: string | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function nextKey(prefix: string, taken: Set<string>): string {
  if (!taken.has(prefix)) return prefix;
  let suffix = 2;
  while (taken.has(`${prefix}_${suffix}`)) suffix += 1;
  return `${prefix}_${suffix}`;
}

export function FormInspector({
  def,
  formId,
  formName,
  issuesByPath,
  dispatch,
  renameForm,
  onRenamed,
}: {
  def: FormDefinition;
  formId: string;
  formName: string;
  issuesByPath: IssuesByPath;
  dispatch: (command: Command | null) => void;
  renameForm: RenameForm;
  onRenamed: (name: string) => void;
}) {
  const [pendingDelete, setPendingDelete] = useState<{ kind: SourceKind; name: string } | null>(null);
  // what the inspector refused to commit, said under the input that holds it
  const [draftIssues, setDraftIssues] = useState<Partial<Record<"responseLimit" | "windowDays", string>>>({});
  const setDraft = (key: "responseLimit" | "windowDays", issue: string | null) =>
    setDraftIssues((current) => ({ ...current, [key]: issue ?? undefined }));
  const withDraft = (key: "responseLimit" | "windowDays", path: string): InspectorIssue[] => [
    ...(draftIssues[key] ? [draftIssues[key]] : []),
    ...(issuesByPath[path] ?? []),
  ];
  const closeAtIssues = issuesByPath["settings.closing.closeAt"] ?? [];
  const responseLimitIssues = withDraft("responseLimit", "settings.closing.responseLimit");
  const windowDaysIssues = withDraft("windowDays", "settings.editing.windowDays");
  const closing = def.settings.closing;
  const timeZone = useTimeZone();
  const closeAtPast = closing.closeAt !== undefined && new Date(closing.closeAt).getTime() < Date.now();
  // Stored working definitions may predate settings.editing (the jsonb is not re-parsed on load)
  const editing = def.settings.editing ?? { enabled: false, windowDays: 30 };

  function saveVariables(variables: Variable[]) {
    dispatch(updateFormMeta({ variables }));
  }

  function sourceCommand(kind: SourceKind, name: string) {
    return kind === "hidden" ? removeHiddenField(name) : removeVariable(name);
  }

  function requestSourceDelete(kind: SourceKind, name: string) {
    const refs = findSourceReferences(def, kind, name);
    if (refs.rules.length === 0 && refs.pipes.length === 0) {
      dispatch(sourceCommand(kind, name));
      return;
    }
    setPendingDelete({ kind, name });
  }

  return (
    <div className="space-y-5">
      <SectionHead as="h3" title="Form" />
      <FormName formId={formId} formName={formName} renameForm={renameForm} onRenamed={onRenamed} />

      <div className="space-y-1.5">
        <Label htmlFor="form-layout">Layout</Label>
        <Select
          id="form-layout"
          value={def.layout}
          {...issueProps("form-layout", issuesByPath.layout ?? [])}
          onChange={(event) => dispatch(updateFormMeta({
            layout: event.currentTarget.value as FormDefinition["layout"],
          }))}
        >
          <option value="classic">Classic</option>
          <option value="focus">Focus</option>
        </Select>
        <InlineIssues inputId="form-layout" issues={issuesByPath.layout ?? []} />
      </div>

      <Fieldset legend="Hidden fields" className="border-t border-border pt-4">
        {def.hiddenFields.map((hiddenField, index) => (
          <div key={index} className="flex items-start gap-2">
            <KeyEditor
              id={`hidden-field-${index}`}
              label={`Hidden field ${index + 1}`}
              value={hiddenField}
              issues={issuesByPath[`hiddenFields.${index}`] ?? []}
              onCommit={(next) => dispatch(renameHiddenField(hiddenField, next))}
            />
            <IconButton
              type="button"
              variant="ghost"
              className="mt-6"
              aria-label={`Remove hidden field ${index + 1}`}
              onClick={() => requestSourceDelete("hidden", hiddenField)}
            >
              <Trash2 aria-hidden="true" className="size-4" />
            </IconButton>
          </div>
        ))}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => dispatch(updateFormMeta({
            hiddenFields: [
              ...def.hiddenFields,
              nextKey("hidden", new Set(def.hiddenFields)),
            ],
          }))}
        >
          <Plus aria-hidden="true" className="size-3.5" />
          Add hidden field
        </Button>
      </Fieldset>

      <Fieldset legend="Data capture" className="border-t border-border pt-4">
        <SwitchRow
          label="Capture UTM parameters"
          checked={def.settings.captureUtm}
          onChange={(captureUtm) => dispatch(updateSettings({ captureUtm }))}
        />
        <p className="text-xs text-muted">
          Saves utm_source, utm_medium, utm_campaign, utm_term and utm_content from the link. Anyone can edit a link, so treat these as hints.
        </p>
      </Fieldset>

      <Fieldset legend="Privacy" className="border-t border-border pt-4">
        <PrivacyLink
          value={def.settings.privacy?.url}
          issues={issuesByPath["settings.privacy.url"] ?? []}
          onCommit={(url) => dispatch(updateSettings({ privacy: { ...def.settings.privacy, url } }))}
        />
      </Fieldset>

      <Fieldset legend="Variables" className="border-t border-border pt-4">
        {def.variables.map((variable, index) => {
          const path = `variables.${index}`;
          return (
            <div key={index} className="space-y-2 rounded-md border border-border p-2">
              <div className="flex items-start gap-2">
                <KeyEditor
                  id={`variable-${index}-name`}
                  label={`Variable ${index + 1}`}
                  value={variable.name}
                  issues={issuesByPath[`${path}.name`] ?? []}
                  onCommit={(name) => dispatch(renameVariable(variable.name, name))}
                />
                <IconButton
                  type="button"
                  variant="ghost"
                  className="mt-6"
                  aria-label={`Remove variable ${index + 1}`}
                  onClick={() => requestSourceDelete("variable", variable.name)}
                >
                  <Trash2 aria-hidden="true" className="size-4" />
                </IconButton>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1.5">
                  <Label htmlFor={`variable-${index}-type`}>Type</Label>
                  <Select
                    id={`variable-${index}-type`}
                    value={variable.type}
                    {...issueProps(`variable-${index}-type`, issuesByPath[`${path}.type`] ?? [])}
                    onChange={(event) => {
                      const type = event.currentTarget.value as Variable["type"];
                      const initial = type === "number"
                        ? (Number.isFinite(Number(variable.initial)) ? Number(variable.initial) : 0)
                        : String(variable.initial);
                      saveVariables(def.variables.map((item, itemIndex) => (
                        itemIndex === index ? { ...item, type, initial } : item
                      )));
                    }}
                  >
                    <option value="text">Text</option>
                    <option value="number">Number</option>
                  </Select>
                  <InlineIssues inputId={`variable-${index}-type`} issues={issuesByPath[`${path}.type`] ?? []} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`variable-${index}-initial`}>Initial value</Label>
                  <Input
                    key={`${path}:initial:${String(variable.initial)}`}
                    id={`variable-${index}-initial`}
                    type={variable.type === "number" ? "number" : "text"}
                    defaultValue={String(variable.initial)}
                    {...issueProps(`variable-${index}-initial`, issuesByPath[`${path}.initial`] ?? [])}
                    onBlur={(event) => {
                      const initial = variable.type === "number"
                        ? Number(event.currentTarget.value)
                        : event.currentTarget.value;
                      if (String(initial) === String(variable.initial)) return;
                      saveVariables(def.variables.map((item, itemIndex) => (
                        itemIndex === index ? { ...item, initial } : item
                      )));
                    }}
                  />
                  <InlineIssues inputId={`variable-${index}-initial`} issues={issuesByPath[`${path}.initial`] ?? []} />
                </div>
              </div>
            </div>
          );
        })}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => saveVariables([
            ...def.variables,
            {
              name: nextKey("variable", new Set(def.variables.map((variable) => variable.name))),
              type: "text",
              initial: "",
            },
          ])}
        >
          <Plus aria-hidden="true" className="size-3.5" />
          Add variable
        </Button>
      </Fieldset>

      <Fieldset legend="Closing" className="border-t border-border pt-4">
        <div className="space-y-1.5">
          <Label htmlFor="closing-close-at">Close at</Label>
          <Input
            key={`closing-close-at:${closing.closeAt ?? ""}`}
            id="closing-close-at"
            type="datetime-local"
            defaultValue={toLocalDateTime(closing.closeAt)}
            {...issueProps("closing-close-at", closeAtIssues)}
            onBlur={(event) => {
              const value = event.currentTarget.value;
              if (value === "") {
                if (closing.closeAt === undefined) return;
                const { closeAt: _closeAt, ...rest } = closing;
                dispatch(updateSettings({ closing: rest }));
                return;
              }
              const parsed = new Date(value);
              if (Number.isNaN(parsed.getTime())) return;
              const closeAt = parsed.toISOString();
              if (closeAt === closing.closeAt) return;
              dispatch(updateSettings({ closing: { ...closing, closeAt } }));
            }}
          />
          <InlineIssues inputId="closing-close-at" issues={closeAtIssues} />
          {timeZone ? <p className="text-xs text-muted">In your time zone, {timeZone}.</p> : null}
          {closeAtPast ? (
            <Alert tone="warning" size="sm">
              {/* The live form reads the published version, so a past time here closes nothing until it is published. */}
              This time has already passed. The live form stops taking responses once a version with
              this close time is published.
            </Alert>
          ) : null}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="closing-response-limit">Response limit</Label>
          <Input
            key={`closing-response-limit:${closing.responseLimit ?? ""}`}
            id="closing-response-limit"
            type="number"
            min={1}
            defaultValue={closing.responseLimit ?? ""}
            {...issueProps("closing-response-limit", responseLimitIssues)}
            onBlur={(event) => {
              const responseLimit = readNumber(event.currentTarget);
              const issue = responseLimit === "" ? null : wholeNumberIssue(responseLimit, 1);
              setDraft("responseLimit", issue);
              if (issue !== null || responseLimit === null) return;
              if (responseLimit === "") {
                if (closing.responseLimit === undefined) return;
                const { responseLimit: _responseLimit, ...rest } = closing;
                dispatch(updateSettings({ closing: rest }));
                return;
              }
              if (responseLimit === closing.responseLimit) return;
              dispatch(updateSettings({ closing: { ...closing, responseLimit } }));
            }}
          />
          <InlineIssues inputId="closing-response-limit" issues={responseLimitIssues} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="closing-closed-message">Closed message</Label>
          <ClosedMessage
            value={closing.closedMessage}
            onCommit={(closedMessage) => {
              if (closedMessage === undefined) {
                const { closedMessage: _closedMessage, ...rest } = closing;
                dispatch(updateSettings({ closing: rest }));
                return;
              }
              dispatch(updateSettings({ closing: { ...closing, closedMessage } }));
            }}
          />
          <p className="text-xs text-muted">Shown to respondents once the form is closed.</p>
        </div>
      </Fieldset>

      <Fieldset legend="Editing after submit" className="border-t border-border pt-4">
        <SwitchRow
          label="Let respondents edit their response"
          checked={editing.enabled}
          onChange={(enabled) => dispatch(updateSettings({ editing: { ...editing, enabled } }))}
        />
        {editing.enabled ? (
          <div className="space-y-1.5">
            <Label htmlFor="editing-window-days">Edit window (days)</Label>
            <Input
              key={`editing-window-days:${editing.windowDays}`}
              id="editing-window-days"
              type="number"
              min={1}
              max={365}
              defaultValue={editing.windowDays}
              {...issueProps("editing-window-days", windowDaysIssues)}
              onBlur={(event) => {
                const value = readNumber(event.currentTarget);
                const windowDays = value === "" ? 30 : value;
                const issue = wholeNumberIssue(windowDays, 1, 365);
                setDraft("windowDays", issue);
                if (issue !== null || windowDays === null || windowDays === editing.windowDays) return;
                dispatch(updateSettings({ editing: { ...editing, windowDays } }));
              }}
            />
            <InlineIssues inputId="editing-window-days" issues={windowDaysIssues} />
            <p className="text-xs text-muted">
              Respondents can edit from their rights link for this many days after submitting.
            </p>
          </div>
        ) : null}
      </Fieldset>

      {pendingDelete ? (
        <DeleteSourceDialog
          definition={def}
          kind={pendingDelete.kind}
          name={pendingDelete.name}
          refs={findSourceReferences(def, pendingDelete.kind, pendingDelete.name)}
          onConfirm={() => {
            setPendingDelete(null);
            dispatch(sourceCommand(pendingDelete.kind, pendingDelete.name));
          }}
          onCancel={() => setPendingDelete(null)}
        />
      ) : null}
    </div>
  );
}
