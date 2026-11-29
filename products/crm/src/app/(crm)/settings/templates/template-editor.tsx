"use client";

import { useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Eye, Monitor, Pencil, Smartphone } from "lucide-react";
import { Button, Field, Input, cx } from "@/components/ui";
import { ModalFooter } from "@/components/modal";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { renderHtmlTemplate, renderTemplate, type TemplateVars } from "@/modules/messaging/render";
import { updateTemplateAction, type TemplateState } from "../actions";
import { deleteTemplateAction } from "./actions";
import { RichTextEditor } from "./rich-text-editor";
import { guardSubmit, useConfirm } from "@brand/react/Dialog";

interface TemplateData {
  id: string;
  slug: string;
  name: string;
  language: string;
  subject: string;
  bodyHtml: string;
  version: number;
  isActive: boolean;
}

interface BrandData {
  name: string;
  fromName: string | null;
  fromEmail: string | null;
}

/** Stand-in contact so the preview shows a real sentence, never `{{firstName}}`. */
const SAMPLE_CONTACT = {
  firstName: "Sarah",
  lastName: "Chen",
  companyName: "Acme Labs",
  dealTitle: "Website redesign",
  email: "sarah.chen@acmelabs.com",
};

/**
 * Minimal shell approximating how a mail client renders the body: white
 * canvas, its own default font, isolated from the app's stylesheet.
 */
function previewDocument(bodyHtml: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>
html,body{margin:0;padding:0;background:#fff}
body{padding:24px;color:#1a1a1a;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;word-wrap:break-word}
img{max-width:100%;height:auto}
a{color:#0b57d0}
</style></head><body>${bodyHtml}</body></html>`;
}

/**
 * A template's Edit dialog: the subject and body with a preview, Active, and
 * Delete at its foot behind a confirm. It closes once the save lands.
 */
export function TemplateEditor({ template, brand }: { template: TemplateData; brand: BrandData }) {
  const t = useTranslations("settings.templates");
  const tc = useTranslations("common");
  const confirm = useConfirm();
  const formRef = useRef<HTMLFormElement>(null);
  const [tab, setTab] = useState<"edit" | "preview">("edit");
  const [width, setWidth] = useState<"desktop" | "mobile">("desktop");
  const [subject, setSubject] = useState(template.subject);
  const [bodyHtml, setBodyHtml] = useState(template.bodyHtml);
  const [state, action, pending] = useActionState<TemplateState, FormData>(updateTemplateAction, {});
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("templateSaved"));

  // Same substitution the worker applies, so the preview can't drift from the send.
  const vars: TemplateVars = useMemo(
    () => ({
      firstName: SAMPLE_CONTACT.firstName,
      lastName: SAMPLE_CONTACT.lastName,
      fullName: `${SAMPLE_CONTACT.firstName} ${SAMPLE_CONTACT.lastName}`,
      companyName: SAMPLE_CONTACT.companyName,
      dealTitle: SAMPLE_CONTACT.dealTitle,
      brandName: brand.name,
      senderName: brand.fromName ?? brand.name,
    }),
    [brand.name, brand.fromName],
  );

  const previewSubject = renderTemplate(subject, vars);
  const previewSrc = previewDocument(renderHtmlTemplate(bodyHtml, vars));
  const fromName = brand.fromName ?? brand.name;

  return (
    <div>
        <form ref={formRef} action={action} className="space-y-4">
          <input type="hidden" name="templateId" value={template.id} />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-xl border border-border bg-card p-0.5">
              {(["edit", "preview"] as const).map((value) => {
                const Icon = value === "edit" ? Pencil : Eye;
                return (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setTab(value)}
                    aria-pressed={tab === value}
                    className={cx(
                      "fx-press inline-flex items-center gap-1.5 rounded-[10px] px-3 py-1.5 text-xs font-medium",
                      tab === value ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Icon className="size-3.5" />
                    {t(value === "edit" ? "edit" : "preview")}
                  </button>
                );
              })}
            </div>
            {tab === "preview" ? (
              <div className="inline-flex rounded-xl border border-border bg-card p-0.5">
                {(["desktop", "mobile"] as const).map((value) => {
                  const Icon = value === "desktop" ? Monitor : Smartphone;
                  return (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setWidth(value)}
                      aria-pressed={width === value}
                      aria-label={t(value)}
                      title={t(value)}
                      className={cx(
                        "fx-press rounded-[10px] px-2.5 py-1.5",
                        width === value ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <Icon className="size-3.5" />
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>

          {/* Kept mounted so edits survive tab switches and always post on submit. */}
          <div className={cx("space-y-4", tab !== "edit" && "hidden")}>
            <Field label={t("subject")}>
              <Input name="subject" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Quick question about {{companyName}}" required />
            </Field>
            <Field label={t("bodyHtml")}>
              <RichTextEditor
                name="bodyHtml"
                value={bodyHtml}
                onChange={setBodyHtml}
                ariaLabel={t("bodyHtml")}
              />
            </Field>
          </div>

          {tab === "preview" ? (
            <div className="space-y-2">
              <div className="mx-auto w-full transition-[max-width] duration-(--fx-motion-slow) ease-(--fx-ease)" style={{ maxWidth: width === "mobile" ? 380 : 640 }}>
                <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
                  <div className="space-y-1 border-b border-border/60 px-4 py-3">
                    <p className="text-sm font-semibold leading-snug text-foreground">{previewSubject}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {fromName}
                      {brand.fromEmail ? ` <${brand.fromEmail}>` : ""}
                    </p>
                    <p className="truncate text-xs text-muted-foreground/70">
                      {t("previewTo")} {SAMPLE_CONTACT.firstName} {SAMPLE_CONTACT.lastName} &lt;{SAMPLE_CONTACT.email}&gt;
                    </p>
                  </div>
                  <iframe
                    title={t("preview")}
                    sandbox=""
                    srcDoc={previewSrc}
                    className="block h-[420px] w-full border-0 bg-white"
                  />
                </div>
              </div>
              <p className="text-center text-xs text-muted-foreground/70">{t("previewSampleNote")}</p>
            </div>
          ) : null}

          {/* Delete posts this form's template id to its own action, behind a
              confirm; deleting is permanent and sent emails are unaffected. */}
          <ModalFooter
            label={t("saveBumps")}
            pending={pending}
            error={state.error}
            extra={
              <>
                <label className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                  <input type="checkbox" name="isActive" defaultChecked={template.isActive} className="size-4 accent-primary" />
                  {t("active")}
                </label>
                <Button
                  type="submit"
                  formAction={deleteTemplateAction}
                  formNoValidate
                  variant="danger"
                  size="sm"
                  className="ml-auto"
                  onClick={guardSubmit(confirm, {
                    title: `Delete "${template.name}"?`,
                    message: `Sequences or automation rules that reference the slug "${template.slug}" will stop sending. Already-sent emails keep their copy.`,
                    confirmLabel: "Delete template",
                  })}
                >
                  Delete template
                </Button>
              </>
            }
          />
        </form>
    </div>
  );
}
