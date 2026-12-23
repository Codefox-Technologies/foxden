"use client";

import { checkImageUrl, type FormDefinition, type Issue, type Page } from "@codefoxai/pampas-core";
import { Button, Chip, Label } from "@/packages/brand/react/controls";
import { Input } from "@/components/ui/input";
import { ScopeLine, SectionHead } from "@/packages/brand/react/Frame";
import { Popover, PopoverContent, PopoverTrigger } from "@/packages/brand/react/Popover";
import { Tabs } from "@/packages/brand/react/Tabs";
import { updatePage } from "@/lib/builder/commands";
import type {
  Command,
  CssReportEntry,
  IssuesByPath,
  Selection,
  ThemePresetOption,
} from "@/lib/builder/types";
import { FieldInspector } from "./inspector/FieldInspector";
import { InlineIssues, issueProps, issueText } from "./inspector/issues";
import { useLiveText } from "./inspector/live-text";
import { FormInspector, type RenameForm } from "./inspector/FormInspector";
import { ImageUpload } from "./inspector/ImageUpload";
import { ScreenInspector } from "./inspector/ScreenInspector";
import {
  ThemeInspector,
  type DeleteThemePreset,
  type InstallFont,
  type SaveThemePreset,
} from "./inspector/ThemeInspector";

const unavailableSavePreset: SaveThemePreset = async () => ({
  error: "Theme presets are unavailable.",
});
const unavailableDeletePreset: DeleteThemePreset = async () => ({
  error: "Theme presets are unavailable.",
});

function issuesInMap(issuesByPath: IssuesByPath): Issue[] {
  return Object.values(issuesByPath).flat();
}

export function selectionForIssue(path: string, def: FormDefinition): Selection {
  const fieldMatch = /^fields\.(\d+)(?:\.|$)/.exec(path);
  if (fieldMatch) {
    const field = def.fields[Number(fieldMatch[1])];
    if (field) return { kind: "field", fieldId: field.id };
  }
  const pageMatch = /^pages\.(\d+)(?:\.|$)/.exec(path);
  if (pageMatch) {
    const page = def.pages[Number(pageMatch[1])];
    if (page) return { kind: "page", pageId: page.id };
  }
  const screenMatch = /^screens\.(welcome|thankYou)(?:\.|$)/.exec(path);
  if (screenMatch) {
    return { kind: "screen", screen: screenMatch[1] as "welcome" | "thankYou" };
  }
  if (/^theme(?:\.|$)/.test(path)) return { kind: "theme" };
  return { kind: "form" };
}

/** Where an issue lives, in the words the builder uses for it. */
export function issuePlace(path: string, def: FormDefinition): string {
  const selection = selectionForIssue(path, def);
  if (selection.kind === "field") {
    const field = def.fields.find((item) => item.id === selection.fieldId);
    return field?.label?.trim() || field?.key || "A field";
  }
  if (selection.kind === "page") {
    const index = def.pages.findIndex((page) => page.id === selection.pageId);
    return def.pages[index]?.title?.trim() || `Page ${index + 1}`;
  }
  if (selection.kind === "screen") return selection.screen === "welcome" ? "Welcome screen" : "Thank-you screen";
  if (selection.kind === "theme") return "Theme";
  if (/^logic(?:\.|$)/.test(path)) return "Logic";
  return "Form settings";
}

/** The definition's issues as one danger chip that opens the list; the inspector pane's head carries it. */
export function IssueSummary({
  def,
  issuesByPath,
  select,
}: {
  def: FormDefinition;
  issuesByPath: IssuesByPath;
  select: (selection: Selection) => void;
}) {
  const issues = issuesInMap(issuesByPath);
  if (issues.length === 0) return null;

  return (
    <Popover>
      <PopoverTrigger aria-label={`${issues.length} ${issues.length === 1 ? "issue" : "issues"}`}>
        <Chip tone="danger">{issues.length} {issues.length === 1 ? "issue" : "issues"}</Chip>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-80 overflow-y-auto p-2">
        <p className="px-2 pb-1 font-heading text-sm font-semibold">Issues to fix</p>
        <div className="space-y-1">
          {issues.map((issue, index) => (
            <Button
              key={`${issue.path}:${issue.code}:${index}`}
              type="button"
              variant="ghost"
              className="h-auto w-full justify-start whitespace-normal px-2 py-1.5 text-left text-xs"
              onClick={() => select(selectionForIssue(issue.path, def))}
            >
              <span><span className="font-medium">{issuePlace(issue.path, def)}</span>: {issueText(issue)}</span>
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

const SECTIONS = [
  { value: "form", label: "Form" },
  { value: "welcome", label: "Welcome" },
  { value: "thankYou", label: "Thank you" },
  { value: "theme", label: "Theme" },
] as const;

/** The tab a selection belongs to; a page or a field is none of them. */
function sectionOf(selection: Selection): string | null {
  if (selection.kind === "form" || selection.kind === "theme") return selection.kind;
  if (selection.kind === "screen") return selection.screen;
  return null;
}

function selectionLabel(def: FormDefinition, selection: Selection): string | null {
  if (selection.kind === "page") {
    const index = def.pages.findIndex((page) => page.id === selection.pageId);
    if (index < 0) return null;
    return def.pages[index].title?.trim() || `Page ${index + 1}`;
  }
  if (selection.kind === "field") {
    const field = def.fields.find((item) => item.id === selection.fieldId);
    if (!field) return null;
    return field.label?.trim() || field.key;
  }
  return null;
}

function PageInspector({
  def,
  pageId,
  issuesByPath,
  dispatch,
  formId,
}: {
  def: FormDefinition;
  pageId: string;
  formId: string;
  issuesByPath: IssuesByPath;
  dispatch: (command: Command | null) => void;
}) {
  const index = def.pages.findIndex((item) => item.id === pageId);
  const page: Page | undefined = def.pages[index];
  if (!page) return <p className="text-sm text-muted">This page no longer exists.</p>;
  const messages = (suffix: string) => issuesByPath[`pages.${index}.${suffix}`] ?? [];

  return (
    <div className="space-y-4">
      <SectionHead as="h3" title={`Page ${index + 1}`} />
      <PageText
        key={`${page.id}-title`}
        id={`${page.id}-title`}
        label="Title"
        value={page.title}
        issues={messages("title")}
        onCommit={(title) => dispatch(updatePage(page.id, { title }))}
      />
      <PageText
        key={`${page.id}-cover`}
        id={`${page.id}-cover`}
        label="Cover image URL"
        url
        value={page.coverImage}
        issues={messages("coverImage")}
        onCommit={(coverImage) => dispatch(updatePage(page.id, { coverImage }))}
      />
      <ImageUpload
        formId={formId}
        label="Cover image"
        value={page.coverImage}
        onChange={(coverImage) => dispatch(updatePage(page.id, { coverImage }))}
      />
    </div>
  );
}

/** A page setting saved as it is typed (useLiveText); an address only once it reads as one. */
function PageText({
  id,
  label,
  url = false,
  value,
  issues,
  onCommit,
}: {
  id: string;
  label: string;
  url?: boolean;
  value?: string;
  issues: Issue[];
  onCommit: (value: string | undefined) => void;
}) {
  const { draft, setDraft, flush } = useLiveText(
    value ?? "",
    (next) => onCommit(next === "" ? undefined : next),
    (next) => !url || next === "" || URL.canParse(next) || !checkImageUrl(next, false),
  );
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type={url ? "url" : undefined}
        spellCheck={!url}
        value={draft}
        {...issueProps(id, issues)}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={flush}
      />
      <InlineIssues inputId={id} issues={issues} />
    </div>
  );
}

export function Inspector({
  def,
  selection,
  dispatch,
  select,
  keysLocked,
  issuesByPath,
  formId,
  formName,
  renameForm,
  onRenamed,
  customPresets = [],
  installedFamilies = [],
  moreFonts = [],
  installFont,
  onFontInstalled,
  cssReport = [],
  savePreset = unavailableSavePreset,
  deletePreset = unavailableDeletePreset,
  onPresetSaved = () => undefined,
  onPresetDeleted = () => undefined,
  dev = true,
}: {
  def: FormDefinition;
  selection: Selection;
  dispatch: (command: Command | null) => void;
  select: (selection: Selection) => void;
  keysLocked: boolean;
  issuesByPath: IssuesByPath;
  formId: string;
  formName: string;
  renameForm: RenameForm;
  onRenamed: (name: string) => void;
  customPresets?: ThemePresetOption[];
  installedFamilies?: string[];
  moreFonts?: { id: string; family: string }[];
  installFont: InstallFont;
  onFontInstalled: (family: string) => void;
  cssReport?: CssReportEntry[];
  savePreset?: SaveThemePreset;
  deletePreset?: DeleteThemePreset;
  onPresetSaved?: (preset: ThemePresetOption) => void;
  onPresetDeleted?: (id: string) => void;
  dev?: boolean;
}) {
  const currentLabel = selectionLabel(def, selection);

  return (
    <div className="flex flex-col gap-4">
      <h2 className="fx-sr-only">Inspector</h2>
      <Tabs
        label="Inspector sections"
        variant="pills"
        size="sm"
        value={sectionOf(selection)}
        onValueChange={(next) => select(next === "form"
          ? { kind: "form" }
          : next === "theme"
            ? { kind: "theme" }
            : { kind: "screen", screen: next as "welcome" | "thankYou" })}
        items={SECTIONS}
      />

      {currentLabel === null ? null : (
        <ScopeLine scope="Editing">{currentLabel}</ScopeLine>
      )}

      {selection.kind === "form" ? (
        <FormInspector
          def={def}
          formId={formId}
          formName={formName}
          issuesByPath={issuesByPath}
          dispatch={dispatch}
          renameForm={renameForm}
          onRenamed={onRenamed}
        />
      ) : null}
      {selection.kind === "page" ? (
        <PageInspector
          def={def}
          pageId={selection.pageId}
          issuesByPath={issuesByPath}
          dispatch={dispatch}
          formId={formId}
        />
      ) : null}
      {selection.kind === "field" ? (
        <FieldInspector
          def={def}
          fieldId={selection.fieldId}
          keysLocked={keysLocked}
          issuesByPath={issuesByPath}
          dispatch={dispatch}
        />
      ) : null}
      {selection.kind === "screen" ? (
        <ScreenInspector
          def={def}
          screen={selection.screen}
          issuesByPath={issuesByPath}
          dispatch={dispatch}
          dev={dev}
          formId={formId}
        />
      ) : null}
      {selection.kind === "theme" ? (
        <ThemeInspector
          def={def}
          customPresets={customPresets}
          installedFamilies={installedFamilies}
          moreFonts={moreFonts}
          installFont={installFont}
          onFontInstalled={onFontInstalled}
          cssReport={cssReport}
          dispatch={dispatch}
          savePreset={savePreset}
          deletePreset={deletePreset}
          onPresetSaved={onPresetSaved}
          onPresetDeleted={onPresetDeleted}
          issuesByPath={issuesByPath}
          formId={formId}
        />
      ) : null}
    </div>
  );
}
