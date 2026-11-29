"use client";

import { useState } from "react";
import { regexIsSafe, TEXT_TYPES, type Field } from "@codefoxai/pampas-core";
import { Fieldset } from "@/packages/brand/react/FormLayout";
import { Input } from "@/components/ui/input";
import { Label, Select } from "@/packages/brand/react/controls";
import { updateField } from "@/lib/builder/commands";
import type { Command, IssuesByPath } from "@/lib/builder/types";
import { InlineIssues, issueProps, readNumber, wholeNumberIssue } from "./issues";

type EditableValidationKey =
  | "minLength"
  | "maxLength"
  | "regex"
  | "min"
  | "max"
  | "minDate"
  | "maxDate"
  | "minSelections"
  | "maxSelections";

/** Limits that come in pairs: the lower one first. */
const PAIRS: Array<[EditableValidationKey, EditableValidationKey]> = [
  ["minLength", "maxLength"],
  ["min", "max"],
  ["minSelections", "maxSelections"],
  ["minDate", "maxDate"],
];

const NUMBER_ISSUE = "Enter a number, or leave it empty for no limit.";
const PATTERN_ISSUE = "This pattern is not valid, or could be too slow to check on long answers. Try a simpler one.";

/** What is wrong with this limit against its partner, said under the one being edited. */
function rangeIssue(validation: Field["validation"], property: EditableValidationKey): string | null {
  const pair = PAIRS.find((item) => item.includes(property));
  if (!pair) return null;
  const [lowKey, highKey] = pair;
  const low = validation[lowKey];
  const high = validation[highKey];
  if (low === undefined || high === undefined || high >= low) return null;
  if (lowKey === "minDate") {
    return property === highKey
      ? "This is before the earliest date. Pick a later one."
      : "This is after the latest date. Pick an earlier one.";
  }
  return property === highKey
    ? `This is below the minimum (${low}). Use ${low} or more.`
    : `This is above the maximum (${high}). Use ${high} or less.`;
}

/** The validation this input's text would make, or the sentence that says why it cannot. */
function draftValidation(
  field: Field,
  property: EditableValidationKey,
  input: HTMLInputElement,
  type: "number" | "text" | "date",
): { validation: Field["validation"] } | { issue: string } {
  const raw = input.value;
  const validation = { ...field.validation };
  const parsed = type === "number" ? readNumber(input) : raw;
  if (parsed === null) return { issue: NUMBER_ISSUE };
  if (property === "regex" && raw !== "" && !regexIsSafe(raw)) return { issue: PATTERN_ISSUE };
  if (raw === "") delete validation[property];
  else (validation as Record<string, unknown>)[property] = parsed;
  const range = rangeIssue(validation, property);
  return range ? { issue: range } : { validation };
}

function ValidationInput({
  field,
  property,
  label,
  type = "number",
  pathPrefix,
  issuesByPath,
  dispatch,
}: {
  field: Field;
  property: EditableValidationKey;
  label: string;
  type?: "number" | "text" | "date";
  pathPrefix: string;
  issuesByPath: IssuesByPath;
  dispatch: (command: Command | null) => void;
}) {
  const current = field.validation[property];
  const path = `${pathPrefix}.validation.${property}`;
  const issues = issuesByPath[path] ?? [];
  const [draftIssue, setDraftIssue] = useState<string | null>(null);
  const inputId = `${field.id}-validation-${property}`;
  const shown = [...(draftIssue ? [draftIssue] : []), ...issues];

  return (
    <div className="space-y-1.5">
      <Label htmlFor={inputId}>{label}</Label>
      <Input
        key={`${field.id}:${property}:${current ?? ""}`}
        id={inputId}
        type={type}
        step={type === "number" ? "any" : undefined}
        defaultValue={current ?? ""}
        {...issueProps(inputId, shown)}
        // A limit that crosses its partner is said as it is typed and never sent, so the
        // server never has to refuse it. A pattern waits for blur: half-typed, it is not one.
        onChange={(event) => {
          const draft = draftValidation(field, property, event.currentTarget, type);
          const live = "issue" in draft && draft.issue !== NUMBER_ISSUE && draft.issue !== PATTERN_ISSUE;
          setDraftIssue(live ? draft.issue : null);
        }}
        onBlur={(event) => {
          const draft = draftValidation(field, property, event.currentTarget, type);
          if ("issue" in draft) {
            setDraftIssue(draft.issue);
            return;
          }
          setDraftIssue(null);
          if (event.currentTarget.value === String(current ?? "")) return;
          dispatch(updateField(field.id, { validation: draft.validation }));
        }}
      />
      <InlineIssues inputId={inputId} issues={shown} />
    </div>
  );
}

function ScaleEditor({
  field,
  pathPrefix,
  issuesByPath,
  dispatch,
}: {
  field: Field;
  pathPrefix: string;
  issuesByPath: IssuesByPath;
  dispatch: (command: Command | null) => void;
}) {
  const [draftIssues, setDraftIssues] = useState<Partial<Record<"min" | "max", string>>>({});
  if (field.type !== "rating" && field.type !== "opinion_scale") return null;
  const scale = field.scale ?? (field.type === "rating" ? { min: 1, max: 5 } : { min: 0, max: 10 });
  const floor = field.type === "rating" ? 1 : 0;

  function saveNumber(property: "min" | "max", input: HTMLInputElement) {
    const value = readNumber(input);
    const crossed = typeof value === "number"
      && (property === "min" ? value > scale.max : value < scale.min);
    const issue = wholeNumberIssue(value === "" ? null : value, floor, 10)
      ?? (crossed
        ? property === "min" ? `Use ${scale.max} or less, the maximum.` : `Use ${scale.min} or more, the minimum.`
        : null);
    setDraftIssues((current) => ({ ...current, [property]: issue ?? undefined }));
    if (issue !== null || value === null || value === "" || value === scale[property]) return;
    dispatch(updateField(field.id, { scale: { ...scale, [property]: value } }));
  }

  function saveLabel(property: "minLabel" | "maxLabel", raw: string) {
    const next = { ...scale };
    if (raw === "") delete next[property];
    else next[property] = raw;
    dispatch(updateField(field.id, { scale: next }));
  }

  return (
    <Fieldset legend="Scale" className="border-t border-border pt-4">
      <div className="grid grid-cols-2 gap-2">
        {(["min", "max"] as const).map((property) => {
          const draft = draftIssues[property];
          const issues = [...(draft ? [draft] : []), ...(issuesByPath[`${pathPrefix}.scale.${property}`] ?? [])];
          const inputId = `${field.id}-scale-${property}`;
          return (
            <div key={property} className="space-y-1.5">
              <Label htmlFor={inputId}>
                {property === "min" ? "Minimum" : "Maximum"}
              </Label>
              <Input
                key={`${field.id}:scale:${property}:${scale[property]}`}
                id={inputId}
                type="number"
                step="1"
                defaultValue={scale[property]}
                {...issueProps(inputId, issues)}
                onBlur={(event) => saveNumber(property, event.currentTarget)}
              />
              <InlineIssues inputId={inputId} issues={issues} />
            </div>
          );
        })}
      </div>
      {(["minLabel", "maxLabel"] as const).map((property) => {
        const issues = issuesByPath[`${pathPrefix}.scale.${property}`] ?? [];
        const inputId = `${field.id}-scale-${property}`;
        return (
          <div key={property} className="space-y-1.5">
            <Label htmlFor={inputId}>
              {property === "minLabel" ? "Minimum label" : "Maximum label"}
            </Label>
            <Input
              key={`${field.id}:scale:${property}:${scale[property] ?? ""}`}
              id={inputId}
              spellCheck
              defaultValue={scale[property] ?? ""}
              {...issueProps(inputId, issues)}
              onBlur={(event) => {
                if (event.currentTarget.value === (scale[property] ?? "")) return;
                saveLabel(property, event.currentTarget.value);
              }}
            />
            <InlineIssues inputId={inputId} issues={issues} />
          </div>
        );
      })}
    </Fieldset>
  );
}

const BYTES_PER_MB = 1_048_576;
const MAX_IMAGE_DIMENSIONS = [1024, 2048, 2560, 4096] as const;

function FileUploadEditor({
  field,
  pathPrefix,
  issuesByPath,
  dispatch,
}: {
  field: Field;
  pathPrefix: string;
  issuesByPath: IssuesByPath;
  dispatch: (command: Command | null) => void;
}) {
  const validation = field.validation;
  const [draftIssues, setDraftIssues] = useState<Partial<Record<"maxFiles" | "maxFileBytes", string>>>({});

  function commit(mutate: (next: Field["validation"]) => void) {
    const next = { ...validation };
    mutate(next);
    dispatch(updateField(field.id, { validation: next }));
  }

  function messages(property: "maxFiles" | "maxFileBytes" | "accept" | "maxImageDimension") {
    const draft = property === "maxFiles" || property === "maxFileBytes" ? draftIssues[property] : undefined;
    return [...(draft ? [draft] : []), ...(issuesByPath[`${pathPrefix}.validation.${property}`] ?? [])];
  }
  function setDraft(property: "maxFiles" | "maxFileBytes", issue: string | null) {
    setDraftIssues((current) => ({ ...current, [property]: issue ?? undefined }));
  }
  const inputId = (property: string) => `${field.id}-validation-${property}`;

  const sizeMb = validation.maxFileBytes === undefined
    ? ""
    : String(validation.maxFileBytes / BYTES_PER_MB);
  const acceptText = (validation.accept ?? []).join(", ");

  return (
    <Fieldset legend="Validation" className="border-t border-border pt-4">
      <div className="space-y-1.5">
        <Label htmlFor={inputId("maxFiles")}>Max files</Label>
        <Input
          key={`${field.id}:maxFiles:${validation.maxFiles ?? ""}`}
          id={inputId("maxFiles")}
          type="number"
          min={1}
          max={20}
          step={1}
          defaultValue={validation.maxFiles ?? ""}
          {...issueProps(inputId("maxFiles"), messages("maxFiles"))}
          onBlur={(event) => {
            const parsed = readNumber(event.currentTarget);
            const issue = parsed === "" ? null : wholeNumberIssue(parsed, 1, 20);
            setDraft("maxFiles", issue);
            if (issue !== null || parsed === null || parsed === (validation.maxFiles ?? "")) return;
            if (parsed === "") {
              commit((next) => delete next.maxFiles);
              return;
            }
            commit((next) => { next.maxFiles = parsed; });
          }}
        />
        <InlineIssues inputId={inputId("maxFiles")} issues={messages("maxFiles")} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={inputId("maxFileBytes")}>Max file size (MB)</Label>
        <Input
          key={`${field.id}:maxFileBytes:${sizeMb}`}
          id={inputId("maxFileBytes")}
          type="number"
          min={1}
          step="any"
          placeholder="10"
          defaultValue={sizeMb}
          {...issueProps(inputId("maxFileBytes"), messages("maxFileBytes"))}
          onBlur={(event) => {
            const raw = event.currentTarget.value;
            const parsed = readNumber(event.currentTarget);
            const issue = parsed === null || (parsed !== "" && parsed <= 0)
              ? "Enter a size above 0 MB, or leave it empty for the default."
              : null;
            setDraft("maxFileBytes", issue);
            if (issue !== null || raw === sizeMb) return;
            if (parsed === "") {
              commit((next) => delete next.maxFileBytes);
              return;
            }
            commit((next) => { next.maxFileBytes = Math.round((parsed as number) * BYTES_PER_MB); });
          }}
        />
        <InlineIssues inputId={inputId("maxFileBytes")} issues={messages("maxFileBytes")} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={inputId("accept")}>Accepted types</Label>
        <Input
          key={`${field.id}:accept:${acceptText}`}
          id={inputId("accept")}
          type="text"
          placeholder=".pdf, image/*"
          defaultValue={acceptText}
          {...issueProps(inputId("accept"), messages("accept"))}
          onBlur={(event) => {
            const raw = event.currentTarget.value;
            if (raw === acceptText) return;
            const accept = raw.split(",").map((entry) => entry.trim()).filter(Boolean);
            commit((next) => {
              if (accept.length === 0) delete next.accept;
              else next.accept = accept;
            });
          }}
        />
        <p className="text-xs text-muted">Comma-separated extensions or MIME types.</p>
        <InlineIssues inputId={inputId("accept")} issues={messages("accept")} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={inputId("maxImageDimension")}>Max image dimension</Label>
        <Select
          id={inputId("maxImageDimension")}
          value={validation.maxImageDimension === undefined
            ? ""
            : String(validation.maxImageDimension)}
          {...issueProps(inputId("maxImageDimension"), messages("maxImageDimension"))}
          onChange={(event) => {
            const raw = event.currentTarget.value;
            commit((next) => {
              if (raw === "") delete next.maxImageDimension;
              else next.maxImageDimension = Number(raw);
            });
          }}
        >
          <option value="">2560 (default)</option>
          {MAX_IMAGE_DIMENSIONS.map((dimension) => (
            <option key={dimension} value={dimension}>{dimension}</option>
          ))}
        </Select>
        <InlineIssues inputId={inputId("maxImageDimension")} issues={messages("maxImageDimension")} />
      </div>
    </Fieldset>
  );
}

export function ValidationEditor({
  field,
  pathPrefix,
  issuesByPath,
  dispatch,
}: {
  field: Field;
  pathPrefix: string;
  issuesByPath: IssuesByPath;
  dispatch: (command: Command | null) => void;
}) {
  const fields: Array<{ property: EditableValidationKey; label: string; type?: "number" | "text" | "date" }> = [];

  if (TEXT_TYPES.includes(field.type)) {
    fields.push(
      { property: "minLength", label: "Minimum length" },
      { property: "maxLength", label: "Maximum length" },
      { property: "regex", label: "Pattern", type: "text" },
    );
  }
  if (field.type === "number") {
    fields.push(
      { property: "min", label: "Minimum" },
      { property: "max", label: "Maximum" },
    );
  }
  if (field.type === "multi_select") {
    fields.push(
      { property: "minSelections", label: "Minimum selections" },
      { property: "maxSelections", label: "Maximum selections" },
    );
  }
  if (field.type === "date") {
    fields.push(
      { property: "minDate", label: "Earliest date", type: "date" },
      { property: "maxDate", label: "Latest date", type: "date" },
    );
  }

  if (
    fields.length === 0
    && field.type !== "rating"
    && field.type !== "opinion_scale"
    && field.type !== "file_upload"
  ) {
    return null;
  }

  return (
    <>
      {fields.length > 0 ? (
        <Fieldset legend="Validation" className="border-t border-border pt-4">
          {fields.map((item) => (
            <ValidationInput
              key={`${field.id}:${item.property}`}
              field={field}
              property={item.property}
              label={item.label}
              type={item.type}
              pathPrefix={pathPrefix}
              issuesByPath={issuesByPath}
              dispatch={dispatch}
            />
          ))}
          {TEXT_TYPES.includes(field.type) ? (
            <p className="text-xs text-muted">
              Pattern is optional: a regular expression every answer must match, like <code className="font-mono">{"^[A-Z]{2}\\d{4}$"}</code>.
            </p>
          ) : null}
        </Fieldset>
      ) : null}
      {field.type === "file_upload" ? (
        <FileUploadEditor
          field={field}
          pathPrefix={pathPrefix}
          issuesByPath={issuesByPath}
          dispatch={dispatch}
        />
      ) : null}
      <ScaleEditor
        field={field}
        pathPrefix={pathPrefix}
        issuesByPath={issuesByPath}
        dispatch={dispatch}
      />
    </>
  );
}
