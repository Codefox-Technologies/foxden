"use client";

import { useActionState, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button, Chip, Label, Select, Textarea } from "@/packages/brand/react/controls";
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
import { AdminUsageLink } from "@/components/AdminUsageLink";
import { Checkbox, RadioCards } from "@/packages/brand/react/Choice";
import { TabPanel, Tabs } from "@/packages/brand/react/Tabs";
import { errorMessage, toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";
import {
  SubmitChordHint,
  SUBMIT_CHORD_ARIA,
  useChordFormSubmit,
} from "@/packages/brand/react/submit-chord";
import { cn } from "@/lib/cn";
import { FORM_KEY, slugifyFormKey } from "@/lib/forms/keys";
import { FIELD_ICONS, FIELD_NAMES } from "./[id]/build/Palette";
import type { TemplateGalleryItem } from "@/lib/templates/registry";
import {
  createFormAction,
  createFromTemplateAction,
  generateFormAction,
  importFormAction,
  type FormActionState,
} from "./actions";

type FormAction = (previous: FormActionState, formData: FormData) => Promise<FormActionState>;

/** useActionState hands a throw to the error boundary, which would take the dialog
 *  with it: a throw answers in the form's alert and a toast instead. */
function answering(action: FormAction, failed: string): FormAction {
  return async (previous, formData) => {
    try {
      return await action(previous, formData);
    } catch (error) {
      if (isRedirect(error)) throw error;
      toastError(failed, error);
      return { error: errorMessage(error) };
    }
  };
}

const createForm = answering(createFormAction, "Could not create the form");
const importForm = answering(importFormAction, "Could not import the form");
const generateForm = answering(generateFormAction, "Could not generate the form");

type DialogTab = "create" | "import" | "templates" | "prompt";

const TAB_LABELS: Record<DialogTab, string> = {
  create: "Create",
  import: "Import",
  templates: "Templates",
  prompt: "Prompt",
};

function ActionError({ error, adminUsageUrl }: { error?: string; adminUsageUrl?: string }) {
  return error ? (
    <p role="alert" className="whitespace-pre-line rounded-md bg-danger-fill px-3 py-2 text-sm text-danger-fg">
      {error}
      {/* Set only beside Codefox Admin's AI refusal: that is where it is changed. */}
      {adminUsageUrl ? <>{" "}<AdminUsageLink href={adminUsageUrl} className="font-medium underline underline-offset-2" /></> : null}
    </p>
  ) : null;
}

/** Every method's footer: its submit, and a way out that is not the Escape key. */
function Footer({ children }: { children?: ReactNode }) {
  return (
    <DialogFooter>
      <DialogClose asChild><Button type="button">Cancel</Button></DialogClose>
      {children}
    </DialogFooter>
  );
}

/** The public path, only for a key that can be one; otherwise the rule it breaks. */
function KeyPreview({ value, note }: { value: string; note?: string }) {
  return (
    <p className="text-xs text-muted">
      {!value || FORM_KEY.test(value)
        ? <>Public path: <span className="font-mono">/f/{value || "…"}</span>{note}</>
        : "A key starts with a letter and uses only lowercase letters, numbers and underscores."}
    </p>
  );
}

/** A template's shape at a glance: its field types, in order, as the same
 * icons the builder palette uses. Structure is the identity of a form —
 * this is what makes two "12 fields" templates read differently. */
function FieldSpine({ fieldTypes }: { fieldTypes: string[] }) {
  const shown = fieldTypes.slice(0, 7);
  const rest = fieldTypes.length - shown.length;
  return (
    <span aria-hidden="true" className="flex items-center gap-1">
      {shown.map((type, index) => {
        const Icon = FIELD_ICONS[type as keyof typeof FIELD_ICONS] ?? FIELD_ICONS.short_text;
        return (
          <span
            key={`${type}-${index}`}
            className="flex size-6 items-center justify-center rounded-md bg-accent-soft text-accent"
          >
            <Icon className="size-3.5" />
          </span>
        );
      })}
      {rest > 0 ? <span className="pl-0.5 text-xs tabular-nums text-muted">+{rest}</span> : null}
    </span>
  );
}

/** The selected template's actual questions, page by page. The card strip says how
 * big a template is; this says whether it is the one you want — before it becomes a
 * draft you have to read in the builder. */
function TemplatePreview({ template }: { template: TemplateGalleryItem }) {
  return (
    <div className="space-y-4">
      {template.preview.map((page, pageIndex) => (
        <div key={pageIndex}>
          {template.preview.length > 1 ? (
            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
              {page.title ?? `Page ${pageIndex + 1}`}
            </p>
          ) : null}
          <ol className="space-y-1.5">
            {page.questions.map((question, index) => {
              const Icon = FIELD_ICONS[question.type as keyof typeof FIELD_ICONS] ?? FIELD_ICONS.short_text;
              return (
                <li key={index} className="flex items-start gap-2 text-sm">
                  <Icon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-accent" />
                  <span className="min-w-0 flex-1">
                    <span className="text-fg">{question.label}</span>
                    {question.required ? <span className="text-accent" aria-label="required"> *</span> : null}
                    <span className="block text-xs text-muted">
                      {FIELD_NAMES[question.type as keyof typeof FIELD_NAMES] ?? question.type}
                    </span>
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      ))}
    </div>
  );
}

export function NewFormDialog({
  aiConfigured,
  initialTab = "create",
  triggerLabel = "New form",
  templates = [],
  defaultOpen,
}: {
  aiConfigured: boolean;
  initialTab?: DialogTab;
  triggerLabel?: string;
  templates?: TemplateGalleryItem[];
  /** Open on arrival (the palette's New form lands on `/forms?new=1`). */
  defaultOpen?: boolean;
}) {
  const router = useRouter();
  const availableTabs: DialogTab[] = aiConfigured
    ? ["create", "import", "templates", "prompt"]
    : ["create", "import", "templates"];
  const resolvedInitialTab = aiConfigured || initialTab !== "prompt" ? initialTab : "import";
  const [tab, setTab] = useState<DialogTab>(resolvedInitialTab);
  const [createName, setCreateName] = useState("");
  const [createKey, setCreateKey] = useState("");
  const [createKeyEdited, setCreateKeyEdited] = useState(false);
  const [importName, setImportName] = useState("");
  const [importKey, setImportKey] = useState("");
  const [importKeyEdited, setImportKeyEdited] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>();
  const [templateName, setTemplateName] = useState("");
  const [templateKey, setTemplateKey] = useState("");
  const [templateKeyEdited, setTemplateKeyEdited] = useState(false);
  const [templateError, setTemplateError] = useState<string>();
  const [templatePending, startTemplateTransition] = useTransition();
  // The builder opens from inside the action, not from an effect on its state: the action's
  // revalidation re-renders /forms, and a first form swaps the empty page for the list, which
  // remounts this dialog and drops that state, so an effect never saw the new form's id.
  const openBuilder = (formId: string, title: string, messages: string[] = []) => {
    toast(title, { tone: "success", description: messages.join(" ") || undefined });
    globalThis.setTimeout(() => router.push(`/forms/${formId}/build`), messages.length ? 1_000 : 0);
  };
  const thenOpen = (action: FormAction, title: string, messagesOf: (state: FormActionState) => string[]): FormAction =>
    async (previous, formData) => {
      const state = await action(previous, formData);
      if (state.formId) openBuilder(state.formId, title, messagesOf(state));
      return state;
    };
  const [createState, createAction, createPending] = useActionState(thenOpen(createForm, "Form created", () => []), {});
  const [importState, importAction, importPending] = useActionState(
    thenOpen(importForm, "Form imported", (state) => (state.stripped?.length ? [`Ignored: ${state.stripped.join(", ")}`] : [])),
    {},
  );
  const [promptName, setPromptName] = useState("");
  const [promptKey, setPromptKey] = useState("");
  const [promptKeyEdited, setPromptKeyEdited] = useState(false);
  const [promptState, promptAction, promptPending] = useActionState(
    thenOpen(generateForm, "Form generated", (state) => [
      ...(state.notes ?? []),
      ...(state.stripped ?? []).map((item) => `Ignored ${item}.`),
    ]),
    {},
  );
  // Cmd/Ctrl+Enter generates. Declared here rather than inline on the form
  // below, which renders only when `aiConfigured` — a hook behind a condition
  // is a hook that changes the render's hook order when the condition does.
  const onPromptChordKeyDown = useChordFormSubmit(!promptPending);
  const selectedTemplate = templates.find((template) => template.id === selectedTemplateId);

  return (
    <>
      <Dialog defaultOpen={defaultOpen} onOpenChange={(open) => open && setTab(resolvedInitialTab)}>
        <DialogTrigger asChild>
          <Button variant="primary">{triggerLabel}</Button>
        </DialogTrigger>
        <DialogContent size="lg" closeLabel="Close">
          <DialogTitle>New form</DialogTitle>
          <DialogDescription>
            {aiConfigured
              ? "Create a blank form, generate from a prompt, start from a template or import a portable JSON definition."
              : "Create a blank form, start from a template or import a portable JSON definition."}
          </DialogDescription>

          {/* The library's Tabs (canon 7): the method is a choice of panel, not four primary buttons. */}
          {/* The Create tab's own height as the floor: the short tabs keep one size, and only the longer ones grow. */}
          <Tabs label="New form method" value={tab} onValueChange={(value) => setTab(value as DialogTab)} className="mt-4 sm:min-h-[22rem]"
            items={availableTabs.map((item) => ({ value: item, label: TAB_LABELS[item] }))}>

          <TabPanel value="create"><form
            action={createAction}
            noValidate
            className="mt-4 space-y-4"
          >
            <ActionError error={createState.error} />
            <div className="space-y-1.5">
              <Label htmlFor="create-name">Name</Label>
              <Input
                id="create-name"
                name="name"
                value={createName}
                required
                onChange={(event) => {
                  setCreateName(event.target.value);
                  if (!createKeyEdited) setCreateKey(slugifyFormKey(event.target.value));
                }}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="create-key">Key</Label>
              <Input
                id="create-key"
                name="key"
                className="font-mono"
                value={createKey}
                required
                pattern="[a-z][a-z0-9_]*"
                onChange={(event) => {
                  setCreateKeyEdited(true);
                  setCreateKey(event.target.value.toLowerCase());
                }}
              />
              <KeyPreview value={createKey} />
            </div>
            <Checkbox name="testMode" label="Test mode" />
            <Footer>
              <Button type="submit" variant="primary" loading={createPending} loadingLabel="Creating…">Create form</Button>
            </Footer>
          </form></TabPanel>

          {aiConfigured ? <TabPanel value="prompt"><form
            action={promptAction}
            onKeyDown={onPromptChordKeyDown}
            noValidate
            className="mt-4 space-y-4"
          >
            <ActionError error={promptState.error} adminUsageUrl={promptState.adminUsageUrl} />
            <div className="space-y-1.5">
              <Label htmlFor="prompt-name">Name</Label>
              <Input
                id="prompt-name"
                name="name"
                value={promptName}
                required
                onChange={(event) => {
                  setPromptName(event.target.value);
                  if (!promptKeyEdited) setPromptKey(slugifyFormKey(event.target.value));
                }}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="prompt-key">Key</Label>
              <Input
                id="prompt-key"
                name="key"
                className="font-mono"
                value={promptKey}
                required
                pattern="[a-z][a-z0-9_]*"
                onChange={(event) => {
                  setPromptKeyEdited(true);
                  setPromptKey(event.target.value.toLowerCase());
                }}
              />
              <KeyPreview value={promptKey} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="prompt-description">Describe the form</Label>
              <Textarea
                id="prompt-description"
                name="prompt"
                rows={6}
                placeholder="For example: A client intake form with contact details, project goals, budget range, and preferred launch date."
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="prompt-document">Reference document (optional)</Label>
              <Input
                id="prompt-document"
                name="documentFile"
                type="file"
                accept=".txt,.md,.markdown,.json,.pdf,.docx"
              />
              <p className="text-xs text-muted">Plain text, Markdown, JSON, PDF or Word; up to 8 MB.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="prompt-document-url">Reference document URL (optional)</Label>
              <Input
                id="prompt-document-url"
                name="documentUrl"
                type="url"
                placeholder="https://example.com/intake.pdf"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="prompt-template">In the style of (optional)</Label>
              <Select id="prompt-template" name="templateId" defaultValue="">
                <option value="">No template</option>
                {templates.map((template) => (
                  <option key={template.id} value={template.id}>{template.name}</option>
                ))}
              </Select>
            </div>
            <Checkbox name="testMode" label="Test mode" />
            <Footer>
              <Button
                type="submit"
                variant="primary"
                loading={promptPending}
                loadingLabel="Generating…"
                aria-keyshortcuts={SUBMIT_CHORD_ARIA}
              >
                Generate form
                {!promptPending && <SubmitChordHint className="fx-kbd" />}
              </Button>
            </Footer>
          </form></TabPanel> : null}

          <TabPanel value="import"><form
            action={importAction}
            noValidate
            className="mt-4 space-y-4"
          >
            <ActionError error={importState.error} />
            <div className="space-y-1.5">
              <Label htmlFor="import-name">Name</Label>
              <Input
                id="import-name"
                name="name"
                value={importName}
                required
                onChange={(event) => {
                  setImportName(event.target.value);
                  if (!importKeyEdited) setImportKey(slugifyFormKey(event.target.value));
                }}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="import-key">Key</Label>
              <Input
                id="import-key"
                name="key"
                className="font-mono"
                value={importKey}
                required
                pattern="[a-z][a-z0-9_]*"
                onChange={(event) => {
                  setImportKeyEdited(true);
                  setImportKey(event.target.value.toLowerCase());
                }}
              />
              <KeyPreview value={importKey} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="import-definition">JSON definition</Label>
              <Textarea
                id="import-definition"
                name="definition"
                className="min-h-48 font-mono text-xs"
                rows={10}
                spellCheck={false}
                required
              />
            </div>
            <Footer>
              <Button type="submit" variant="primary" loading={importPending} loadingLabel="Importing…">Import form</Button>
            </Footer>
          </form></TabPanel>

          <TabPanel value="templates"><div
            className="mt-4 space-y-4"
          >
            <div className="grid gap-4 sm:grid-cols-[1fr_20rem]">
            <div className="grid max-h-[46vh] gap-2.5 overflow-y-auto pr-1">
              <RadioCards
                aria-label="Template"
                value={selectedTemplateId ?? ""}
                onValueChange={(id) => {
                  const name = templates.find((template) => template.id === id)?.name ?? "";
                  setSelectedTemplateId(id);
                  setTemplateName(name);
                  if (!templateKeyEdited) setTemplateKey(slugifyFormKey(name));
                  setTemplateError(undefined);
                }}
                options={templates.map((template) => ({
                  value: template.id,
                  label: (
                    <>
                      <FieldSpine fieldTypes={template.fieldTypes} />
                      <span className="mt-2.5 flex items-baseline justify-between gap-3">
                        <span className="font-heading text-sm font-semibold text-fg">{template.name}</span>
                        <span className="shrink-0 text-xs font-normal tabular-nums text-muted">{template.fieldCount} fields</span>
                      </span>
                    </>
                  ),
                  description: (
                    <>
                      {template.description}
                      {template.badges.length ? (
                        <span className="mt-2.5 flex flex-wrap gap-1">
                          {template.badges.map((badge) => (
                            <Chip key={badge}>{badge.replace("-", " ")}</Chip>
                          ))}
                        </span>
                      ) : null}
                    </>
                  ),
                }))}
              />
            </div>

            <aside
              aria-live="polite"
              className="hidden max-h-[46vh] overflow-y-auto rounded-lg border border-border bg-bg p-4 sm:block"
            >
              {selectedTemplate ? (
                <>
                  <h3 className="font-heading text-sm font-semibold text-fg">
                    {selectedTemplate.name}
                  </h3>
                  <p className="mb-3 mt-0.5 text-xs text-muted">
                    {selectedTemplate.preview.length > 1
                      ? `${selectedTemplate.fieldCount} questions across ${selectedTemplate.preview.length} pages`
                      : `${selectedTemplate.fieldCount} questions`}
                  </p>
                  <TemplatePreview template={selectedTemplate} />
                </>
              ) : (
                <p className="text-sm text-muted">Pick a template to read its questions.</p>
              )}
            </aside>
            </div>

            {selectedTemplate ? (
              <form
                noValidate
                className="space-y-4 border-t border-border pt-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  setTemplateError(undefined);
                  startTemplateTransition(async () => {
                    const result = await createFromTemplateAction(selectedTemplate.id, templateName, templateKeyEdited ? templateKey : undefined).catch((err: unknown) => {
                      if (isRedirect(err)) throw err;
                      setTemplateError(errorMessage(err));
                      toastError("Could not create the form", err);
                      return null;
                    });
                    if (!result) return;
                    if (result.error) {
                      setTemplateError(result.error);
                      return;
                    }
                    if (result.formId) {
                      toast("Form created from the template", { tone: "success" });
                      router.push(`/forms/${result.formId}/build`);
                    }
                  });
                }}
              >
                <ActionError error={templateError} />
                <div className="space-y-1.5">
                  <Label htmlFor="template-name">Form name</Label>
                  <Input
                    id="template-name"
                    value={templateName}
                    required
                    onChange={(event) => {
                      setTemplateName(event.target.value);
                      if (!templateKeyEdited) setTemplateKey(slugifyFormKey(event.target.value));
                    }}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="template-key">Key</Label>
                  <Input
                    id="template-key"
                    className="font-mono"
                    value={templateKey}
                    required
                    onChange={(event) => {
                      setTemplateKeyEdited(true);
                      setTemplateKey(event.target.value.toLowerCase());
                    }}
                  />
                  <KeyPreview value={templateKey} note={templateKeyEdited ? undefined : ". If another form already uses it, a number is added."} />
                </div>
                <p className="text-xs text-muted">This creates an unpublished draft. Review it in the builder, then publish.</p>
                <Footer>
                  <Button type="submit" variant="primary" loading={templatePending} loadingLabel="Creating…">Create from template</Button>
                </Footer>
              </form>
            ) : (
              <>
                <p className="text-sm text-muted">Choose a template to name your form.</p>
                <Footer />
              </>
            )}
          </div></TabPanel>
          </Tabs>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function TemplateButton({ aiConfigured, templates = [] }: { aiConfigured: boolean; templates?: TemplateGalleryItem[] }) {
  return <NewFormDialog aiConfigured={aiConfigured} initialTab="templates" triggerLabel="Choose a template" templates={templates} />;
}

export function PromptButton({ aiConfigured, templates = [] }: { aiConfigured: boolean; templates?: TemplateGalleryItem[] }) {
  return <NewFormDialog aiConfigured={aiConfigured} initialTab="prompt" triggerLabel="Start from a prompt" templates={templates} />;
}
