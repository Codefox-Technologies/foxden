"use client";

import { useLayoutEffect, useRef } from "react";
import { Lock } from "lucide-react";
import {
  CHOICE_TYPES,
  TEXT_TYPES,
  type Field,
  type FormDefinition,
} from "@codefoxai/pampas-core";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Switch } from "@/packages/brand/react/Choice";
import { Label, Textarea } from "@/packages/brand/react/controls";
import { Input } from "@/components/ui/input";
import { Tooltip } from "@/packages/brand/react/Popover";
import { updateField } from "@/lib/builder/commands";
import type { Command, IssuesByPath } from "@/lib/builder/types";
import { cn } from "@/lib/cn";
import { OptionsEditor } from "./OptionsEditor";
import { ValidationEditor } from "./ValidationEditor";
import { InlineIssues, issueProps, SLUG_RULE, type InspectorIssue } from "./issues";
import { useLiveText } from "./live-text";
import { FIELD_NAMES } from "../Palette";

const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;
const EMPTY_LABEL = "Add a label. Without one, people see only the answer box.";
const FIXED_SEMANTICS: Partial<Record<Field["type"], string>> = {
  email: "Email format is validated automatically.",
  phone: "Phone answers use the built-in phone rules.",
  url: "URL format and scheme are validated automatically.",
};

function autosize(element: HTMLTextAreaElement | null) {
  if (!element) return;
  element.style.height = "auto";
  element.style.height = `${element.scrollHeight}px`;
}

function LiveTextarea({
  id,
  label,
  value,
  optional = false,
  issues,
  onCommit,
}: {
  id: string;
  label: string;
  value?: string;
  optional?: boolean;
  issues: InspectorIssue[];
  onCommit: (value: string | undefined) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const { draft, setDraft, flush } = useLiveText(value ?? "", (next) => (
    onCommit(optional && next === "" ? undefined : next)
  ));
  useLayoutEffect(() => autosize(ref.current), [draft]);

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Textarea
        ref={ref}
        id={id}
        rows={2}
        value={draft}
        {...issueProps(id, issues)}
        className="min-h-16 resize-none overflow-hidden"
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={flush}
      />
      <InlineIssues inputId={id} issues={issues} />
    </div>
  );
}

function LiveInput({
  id,
  label,
  value,
  className,
  singleLine = false,
  issues,
  onCommit,
}: {
  id: string;
  label: string;
  value?: string;
  className?: string;
  /** Strip line breaks a paste brings in: the field shows on one line everywhere. */
  singleLine?: boolean;
  issues: InspectorIssue[];
  onCommit: (value: string | undefined) => void;
}) {
  const { draft, setDraft, flush } = useLiveText(value ?? "", (next) => (
    onCommit(next === "" ? undefined : next)
  ));
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        spellCheck
        value={draft}
        className={className}
        {...issueProps(id, issues)}
        onChange={(event) => setDraft(
          singleLine ? event.currentTarget.value.replace(/\s*[\r\n]+\s*/g, " ") : event.currentTarget.value,
        )}
        onBlur={flush}
      />
      <InlineIssues inputId={id} issues={issues} />
    </div>
  );
}

function keyIssue(key: string, taken: ReadonlySet<string>): string | null {
  if (key === "") return "Enter a key. It names this answer in exports and integrations.";
  if (!KEY_PATTERN.test(key)) return SLUG_RULE;
  return taken.has(key) ? "Another field already uses this key." : null;
}

function KeyInput({
  field,
  takenKeys,
  keysLocked,
  issues,
  dispatch,
}: {
  field: Field;
  takenKeys: ReadonlySet<string>;
  keysLocked: boolean;
  issues: InspectorIssue[];
  dispatch: (command: Command | null) => void;
}) {
  const inputId = `${field.id}-key`;
  // A key that is not valid yet stays here with its message; the saved key keeps working.
  const { draft, setDraft, flush } = useLiveText(
    field.key,
    (key) => dispatch(updateField(field.id, { key })),
    (key) => keyIssue(key, takenKeys) === null,
  );
  const draftIssue = keyIssue(draft, takenKeys);
  const shown = [...(draftIssue ? [draftIssue] : []), ...issues];
  const input = (
    <Input
      id={inputId}
      value={draft}
      className="font-mono"
      disabled={keysLocked}
      pattern="[a-z][a-z0-9_]*"
      {...issueProps(inputId, shown)}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={flush}
    />
  );

  return (
    <div className="space-y-1.5">
      <Label htmlFor={`${field.id}-key`} className="flex items-center gap-1.5">
        Key
        {keysLocked ? <Lock aria-hidden="true" className="size-3.5 text-muted" /> : null}
      </Label>
      {keysLocked ? (
        <Tooltip content="Keys lock once responses exist">
          <span className="block">{input}</span>
        </Tooltip>
      ) : input}
      <InlineIssues inputId={inputId} issues={shown} />
    </div>
  );
}

export function SwitchRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  // The library's switch, its label before it so the row reads as a setting.
  return (
    <Switch
      label={label}
      labelPosition="left"
      checked={checked}
      onCheckedChange={onChange}
      className="w-full justify-between"
    />
  );
}

export function FieldInspector({
  def,
  fieldId,
  keysLocked,
  issuesByPath,
  dispatch,
}: {
  def: FormDefinition;
  fieldId: string;
  keysLocked: boolean;
  issuesByPath: IssuesByPath;
  dispatch: (command: Command | null) => void;
}) {
  const fieldIndex = def.fields.findIndex((item) => item.id === fieldId);
  const field = def.fields[fieldIndex];
  if (!field) return <p className="text-sm text-muted">This field no longer exists.</p>;
  const pathPrefix = `fields.${fieldIndex}`;
  const messages = (suffix: string) => issuesByPath[`${pathPrefix}.${suffix}`] ?? [];
  const contentOnly = field.type === "statement" || field.type === "section";
  const fixedSemantics = FIXED_SEMANTICS[field.type];
  const isMatrix = field.type === "matrix";

  return (
    <div className="space-y-4">
      <div>
        <SectionHead as="h3" title="Field" aside={FIELD_NAMES[field.type] ?? field.type} />
      </div>

      {/* Text reaches the definition as it is typed (useLiveText), so the canvas
          and outline follow along and autosave never misses a word. */}
      <LiveInput
        key={`${field.id}-label`}
        id={`${field.id}-label`}
        label="Label"
        value={field.label}
        singleLine
        issues={[...(field.label.trim() === "" ? [EMPTY_LABEL] : []), ...messages("label")]}
        onCommit={(label) => dispatch(updateField(field.id, { label: label ?? "" }))}
      />
      <LiveTextarea
        key={`${field.id}-hint`}
        id={`${field.id}-hint`}
        label="Hint"
        value={field.hint}
        optional
        issues={messages("hint")}
        onCommit={(hint) => dispatch(updateField(field.id, { hint }))}
      />

      {contentOnly ? null : (
        <>
          <KeyInput
            key={`${field.id}:key`}
            field={field}
            takenKeys={new Set(def.fields.filter((item) => item.id !== field.id).map((item) => item.key))}
            keysLocked={keysLocked}
            issues={messages("key")}
            dispatch={dispatch}
          />
          <div className="space-y-2 border-t border-border pt-4">
            <SwitchRow
              label="Required"
              checked={field.required}
              onChange={(required) => dispatch(updateField(field.id, { required }))}
            />
            <SwitchRow
              label="Prefillable"
              checked={field.prefillable}
              onChange={(prefillable) => dispatch(updateField(field.id, { prefillable }))}
            />
            <SwitchRow
              label="Hidden by default"
              checked={field.hiddenByDefault}
              onChange={(hiddenByDefault) => dispatch(updateField(field.id, { hiddenByDefault }))}
            />
          </div>
          {TEXT_TYPES.includes(field.type) ? (
            <LiveInput
              key={`${field.id}-placeholder`}
              id={`${field.id}-placeholder`}
              label="Placeholder"
              value={field.placeholder}
              issues={messages("placeholder")}
              onCommit={(placeholder) => dispatch(updateField(field.id, { placeholder }))}
            />
          ) : null}
          {fixedSemantics ? (
            <p className="rounded-md border border-border p-2 text-xs text-muted">
              {fixedSemantics}
            </p>
          ) : null}
          {CHOICE_TYPES.includes(field.type) ? (
            <OptionsEditor
              field={field}
              pathPrefix={pathPrefix}
              issuesByPath={issuesByPath}
              dispatch={dispatch}
            />
          ) : null}
          {CHOICE_TYPES.includes(field.type) ? (
            <div className={cn("space-y-2", "border-t border-border pt-4")}>
              <SwitchRow
                label="Allow other"
                checked={field.allowOther}
                onChange={(allowOther) => dispatch(updateField(field.id, { allowOther }))}
              />
              <SwitchRow
                label="Randomize"
                checked={field.randomize}
                onChange={(randomize) => dispatch(updateField(field.id, { randomize }))}
              />
              {field.type === "select" || field.type === "multi_select" ? (
                <SwitchRow
                  label="Dropdown layout"
                  checked={field.layout.dropdown ?? false}
                  onChange={(dropdown) => dispatch(updateField(field.id, {
                    layout: { ...field.layout, dropdown },
                  }))}
                />
              ) : null}
            </div>
          ) : null}
          {isMatrix ? (
            <>
              <OptionsEditor
                field={field}
                pathPrefix={pathPrefix}
                issuesByPath={issuesByPath}
                dispatch={dispatch}
                slot="rows"
                legend="Rows"
                itemLabel="Row"
              />
              <OptionsEditor
                field={field}
                pathPrefix={pathPrefix}
                issuesByPath={issuesByPath}
                dispatch={dispatch}
                slot="columns"
                legend="Columns"
                itemLabel="Column"
              />
              <div className="space-y-2 border-t border-border pt-4">
                <SwitchRow
                  label="Multiple answers per row"
                  checked={field.multiple}
                  onChange={(multiple) => dispatch(updateField(field.id, { multiple }))}
                />
              </div>
            </>
          ) : null}
          {/* keyed by field: a refused draft (a bad pattern) belongs to this field only */}
          <ValidationEditor
            key={`${field.id}:validation`}
            field={field}
            pathPrefix={pathPrefix}
            issuesByPath={issuesByPath}
            dispatch={dispatch}
          />
        </>
      )}
    </div>
  );
}
