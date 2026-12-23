"use client";

import { useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Chip, Label, Textarea } from "@/packages/brand/react/controls";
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
import { RadioCards } from "@/packages/brand/react/Choice";
import { TabPanel, Tabs } from "@/packages/brand/react/Tabs";
import { errorMessage, toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";
import {
  SubmitChordHint,
  SUBMIT_CHORD_ARIA,
  useChordFormSubmit,
} from "@/packages/brand/react/submit-chord";
import { FORM_KEY, slugifyFormKey } from "@/lib/forms/keys";
import { FIELD_ICONS, FIELD_NAMES } from "./[id]/build/Palette";
import type { TemplateGalleryItem } from "@/lib/templates/registry";
import {
  createFormAction,
  createFromTemplateAction,
  generateFormAction,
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
const fromTemplate = answering(createFromTemplateAction, "Could not create the form");
const generateForm = answering(generateFormAction, "Could not generate the form");

type Method = "blank" | "template" | "prompt";

const METHODS: Record<Method, { label: string; submit: string; pending: string }> = {
  blank: { label: "Blank", submit: "Create form", pending: "Creating…" },
  template: { label: "Template", submit: "Create from template", pending: "Creating…" },
  prompt: { label: "Prompt", submit: "Generate form", pending: "Generating…" },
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

/** One dialog for a new form: how it starts, then its name and key, whichever way was chosen. */
export function NewFormDialog({
  aiConfigured,
  initialTab = "blank",
  triggerLabel = "New form",
  templates = [],
  defaultOpen,
}: {
  aiConfigured: boolean;
  initialTab?: Method;
  triggerLabel?: string;
  templates?: TemplateGalleryItem[];
  /** Open on arrival (the palette's New form lands on `/forms?new=1`). */
  defaultOpen?: boolean;
}) {
  const router = useRouter();
  const [method, setMethod] = useState<Method>(initialTab);
  const [name, setName] = useState("");
  const [nameTyped, setNameTyped] = useState(false);
  const [key, setKey] = useState("");
  const [keyTyped, setKeyTyped] = useState(false);
  const [templateId, setTemplateId] = useState<string>();
  // The builder opens from inside the action, not from an effect on its state: the action's
  // revalidation re-renders /forms, and a first form swaps the empty page for the list, which
  // remounts this dialog and drops that state, so an effect never saw the new form's id.
  const [state, submit, pending] = useActionState<FormActionState & { method?: Method }, FormData>(async (previous, formData) => {
    const result = await { blank: createForm, template: fromTemplate, prompt: generateForm }[method](previous, formData);
    if (result.formId) {
      const messages = [...(result.notes ?? []), ...(result.stripped ?? []).map((item) => `Ignored ${item}.`)];
      toast(method === "prompt" ? "Form generated" : "Form created", { tone: "success", description: messages.join(" ") || undefined });
      globalThis.setTimeout(() => router.push(`/forms/${result.formId}/build`), messages.length ? 1_000 : 0);
    }
    return { ...result, method };
  }, {});
  const onChordKeyDown = useChordFormSubmit(!pending);
  const template = templates.find((item) => item.id === templateId);

  function rename(next: string) {
    setName(next);
    if (!keyTyped) setKey(slugifyFormKey(next));
  }

  return (
    <Dialog defaultOpen={defaultOpen} onOpenChange={(open) => open && setMethod(initialTab)}>
      <DialogTrigger asChild>
        <Button variant="primary">{triggerLabel}</Button>
      </DialogTrigger>
      <DialogContent size="lg" closeLabel="Close">
        <DialogTitle>New form</DialogTitle>
        <DialogDescription>It starts as a draft. Nobody can open it until you publish.</DialogDescription>

        <form action={submit} onKeyDown={onChordKeyDown} noValidate className="mt-4 space-y-4">
          <Tabs
            label="How the form starts"
            value={method}
            onValueChange={(value) => setMethod(value as Method)}
            items={(aiConfigured ? ["blank", "template", "prompt"] as const : ["blank", "template"] as const).map((item) => ({ value: item, label: METHODS[item].label }))}
          >
            <TabPanel value="blank">{null}</TabPanel>

            <TabPanel value="template">
              <input type="hidden" name="templateId" value={templateId ?? ""} />
              <div className="mt-4 grid gap-4 sm:grid-cols-[1fr_20rem]">
                <div className="grid max-h-[40vh] gap-2.5 overflow-y-auto pr-1">
                  <RadioCards
                    aria-label="Template"
                    value={templateId ?? ""}
                    onValueChange={(id) => {
                      setTemplateId(id);
                      if (!nameTyped) rename(templates.find((item) => item.id === id)?.name ?? "");
                    }}
                    options={templates.map((item) => ({
                      value: item.id,
                      label: (
                        <>
                          <FieldSpine fieldTypes={item.fieldTypes} />
                          <span className="mt-2.5 flex items-baseline justify-between gap-3">
                            <span className="font-heading text-sm font-semibold text-fg">{item.name}</span>
                            <span className="shrink-0 text-xs font-normal tabular-nums text-muted">{item.fieldCount} fields</span>
                          </span>
                        </>
                      ),
                      description: (
                        <>
                          {item.description}
                          {item.badges.length ? (
                            <span className="mt-2.5 flex flex-wrap gap-1">
                              {item.badges.map((badge) => (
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
                  className="hidden max-h-[40vh] overflow-y-auto rounded-lg border border-border bg-bg p-4 sm:block"
                >
                  {template ? (
                    <>
                      <h3 className="mb-3 font-heading text-sm font-semibold text-fg">{template.name}</h3>
                      <TemplatePreview template={template} />
                    </>
                  ) : (
                    <p className="text-sm text-muted">Pick a template to read its questions.</p>
                  )}
                </aside>
              </div>
            </TabPanel>

            {aiConfigured ? (
              <TabPanel value="prompt">
                <div className="mt-4 space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="new-form-prompt">Describe the form</Label>
                    <Textarea
                      id="new-form-prompt"
                      name="prompt"
                      rows={5}
                      placeholder="For example: A client intake form with contact details, project goals, budget range, and preferred launch date."
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="new-form-document">Reference document (optional)</Label>
                    <Input
                      id="new-form-document"
                      name="documentFile"
                      type="file"
                      accept=".txt,.md,.markdown,.json,.pdf,.docx"
                    />
                    <p className="text-xs text-muted">Plain text, Markdown, JSON, PDF or Word; up to 8 MB.</p>
                  </div>
                </div>
              </TabPanel>
            ) : null}
          </Tabs>

          {state.method === method ? <ActionError error={state.error} adminUsageUrl={state.adminUsageUrl} /> : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="new-form-name">Name</Label>
              <Input
                id="new-form-name"
                name="name"
                value={name}
                required
                onChange={(event) => {
                  setNameTyped(event.target.value !== "");
                  rename(event.target.value);
                }}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-form-key">Key</Label>
              <Input
                id="new-form-key"
                name="key"
                className="font-mono"
                value={key}
                required
                onChange={(event) => {
                  setKeyTyped(event.target.value !== "");
                  setKey(event.target.value.toLowerCase());
                }}
              />
              <input type="hidden" name="keyTyped" value={keyTyped ? "1" : ""} />
              <KeyPreview value={key} note={keyTyped ? undefined : ". If another form uses it, a number is added."} />
            </div>
          </div>

          <DialogFooter>
            <DialogClose asChild><Button type="button">Cancel</Button></DialogClose>
            <Button type="submit" variant="primary" loading={pending} loadingLabel={METHODS[method].pending} aria-keyshortcuts={SUBMIT_CHORD_ARIA}>
              {METHODS[method].submit}
              {!pending && <SubmitChordHint className="fx-kbd" />}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
