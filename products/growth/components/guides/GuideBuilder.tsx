"use client";

import { useMemo, useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { RadioCards, Switch } from "@/packages/brand/react/Choice";
import { Button, buttonClass, IconButton, Select } from "@/packages/brand/react/controls";
import { Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field, FormActions, FormSection } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { toast } from "@/packages/brand/react/Toaster";
import { ImageLibrary, type LibraryImage } from "@/components/email-editor/Palette";
import type { FormField, GuideDelivery, GuideNewsletterAsk } from "@/lib/db/schema";
import type { GuideInput } from "@/lib/guides/guides";
import { guideMail } from "@/lib/guides/mail";
import { guidePreviewHtml } from "@/lib/guides/preview";
import { guideViewOf, type TopicBox } from "@/lib/guides/views";
import { GUIDE_COPY, GUIDE_DEFAULTS, GUIDE_LIMITS } from "@/lib/guides/words";
import type { PageContext } from "@/lib/pages/render";
import { GuideFile, type GuideFileView } from "./GuideFile";
import { GuideThumb } from "./GuideThumb";
import "./guides.css";
import "@/components/pages/pages.css";

/** Save sends only what changed; the file goes up on its own. */

export interface GuideDraft {
  name: string;
  title: string;
  description: string;
  cover: string;
  fields: FormField[];
  buttonLabel: string;
  afterMessage: string;
  emailLine: string;
  formId: string;
  /** With the guide (the default) or separately, with an unticked box. */
  newsletterAsk: GuideNewsletterAsk;
  delivery: GuideDelivery;
}

export interface GuideBuilderProps {
  guide: { id: string; publicKey: string; archived: boolean; switchedOff: boolean };
  initial: GuideDraft;
  file: GuideFileView | null;
  forms: Array<TopicBox & { name: string }>;
  images: LibraryImage[];
  page: PageContext;
  save: (input: GuideInput) => Promise<ActionState>;
  /** Save is the page's main action, unless something above it waits for this viewer's decision. */
  lead?: boolean;
}

const LABELS = { first_name: "First name", last_name: "Last name", company: "Company" } as const;
type Kind = keyof typeof LABELS;

export function GuideBuilder({ guide, initial, file, forms, images: firstImages, page, save, lead = true }: GuideBuilderProps) {
  const [d, setD] = useState<GuideDraft>(initial);
  const [view, setView] = useState<"desktop" | "phone">("desktop");
  const [picking, setPicking] = useState(false);
  const [mailOpen, setMailOpen] = useState(false);
  const [images, setImages] = useState(firstImages);
  const set = <K extends keyof GuideDraft>(key: K, value: GuideDraft[K]) => setD((was) => ({ ...was, [key]: value }));
  const box = forms.find((f) => f.formId === d.formId) ?? null;

  // Drawn as once it takes requests: a guide still being built shows its form, and the line under the
  // preview says why it takes none yet.
  const html = useMemo(() => {
    const view = guideViewOf({ id: guide.id, publicKey: guide.publicKey, title: d.title, description: d.description, cover: d.cover, fields: d.fields, buttonLabel: d.buttonLabel, afterMessage: d.afterMessage, delivery: d.delivery, newsletterAsk: d.newsletterAsk, archivedAt: guide.archived ? new Date(0) : null, switchedOffAt: null, fileId: file?.id ?? null }, box);
    return guidePreviewHtml({ ...view, state: view.state === "archived" ? "archived" : "open" }, page);
  }, [d, box, guide, file, page]);

  // The real delivery email (`lib/guides/mail.ts`): the newsletter's yes shows when the box is chosen, as
  // it would for someone who ticked it.
  const mail = useMemo(() => {
    const at = (path: string) => `${page.baseUrl.replace(/\/+$/, "")}${path}`;
    return guideMail({
      company: page.company.name || "Your company",
      accent: page.companyAccent,
      logoUrl: page.company.logoUrl ? at(page.company.logoUrl) : null,
      title: d.title || "The guide's title",
      emailLine: d.emailLine,
      file: file?.size ?? "PDF",
      downloadUrl: at("/d/your-own-link"),
      host: new URL(page.baseUrl).host,
      topic: box && d.newsletterAsk === "box" ? { topics: box.topics, url: at("/confirm/their-own-link") } : null,
      joined: box && d.newsletterAsk === "with" ? box.topics : null,
    });
  }, [d.title, d.emailLine, d.newsletterAsk, file, box, page]);

  const changeField = (i: number, change: Partial<FormField>) => set("fields", d.fields.map((f, j) => (j === i ? { ...f, ...change } : f)));
  const input = (): GuideInput => ({ ...d, formId: d.formId || null });

  return (
    <div className="growth-form-builder">
      <div className="growth-stack">
        <FormSection stacked title="The file" description="What people get when they ask. It is kept in Documents, the suite's one store for files.">
          <GuideFile guideId={guide.id} file={file} disabled={guide.archived} />
        </FormSection>

        <ActionForm
          action={async () => save(input())}
          className="growth-stack"
          onSuccess={(state) => toast(state.notice ?? "Saved.", { tone: "success" })}
          footer={
            guide.archived ? null : (
              <FormActions className="growth-form-save">
                <SubmitButton className={buttonClass({ variant: lead ? "primary" : "secondary" })} pendingLabel="Saving…">
                  Save the guide
                </SubmitButton>
              </FormActions>
            )
          }
        >
          <FormSection stacked title="Words" description="What people read where the guide is offered. Only your team sees its name.">
            <Field label="Guide's name" required>
              <Input value={d.name} onValueChange={(v) => set("name", v)} maxLength={GUIDE_LIMITS.name} />
            </Field>
            <Field label="Title" required>
              <Input value={d.title} onValueChange={(v) => set("title", v)} maxLength={GUIDE_LIMITS.title} />
            </Field>
            <Field label="Words under the title" optional>
              <Textarea value={d.description} onValueChange={(v) => set("description", v)} maxLength={GUIDE_LIMITS.description} rows={3} autoGrow showCount />
            </Field>
            <Field label="Cover" optional hint="A picture from your image library, shown above the title.">
              <div className="growth-guide-cover">
                {d.cover ? <GuideThumb cover={d.cover} type={null} size="lg" /> : null}
                <Button type="button" size="sm" onClick={() => setPicking(true)}>
                  <Icon name="image" /> {d.cover ? "Change the picture" : "Choose a picture"}
                </Button>
                {d.cover ? (
                  <Button type="button" size="sm" variant="ghost" onClick={() => set("cover", "")}>
                    Remove
                  </Button>
                ) : null}
              </div>
            </Field>
            <Field label="The button's words" required>
              <Input value={d.buttonLabel} onValueChange={(v) => set("buttonLabel", v)} maxLength={GUIDE_LIMITS.button} />
            </Field>
            <Field label="Words after asking" optional hint={`Left empty: "${GUIDE_DEFAULTS.after}"`}>
              <Textarea value={d.afterMessage} onValueChange={(v) => set("afterMessage", v)} maxLength={GUIDE_LIMITS.after} rows={2} autoGrow />
            </Field>
          </FormSection>

          <FormSection stacked title="What it asks" description="Beyond the email address, which every guide asks. Ask only what you will use.">
            {d.fields.length === 0 ? <p className="growth-muted">Only the email address.</p> : null}
            <ul className="growth-form-fields" aria-label="Fields">
              {d.fields.map((f, i) => (
                <li key={f.field} className="growth-form-field">
                  <Field label={`${LABELS[f.field as Kind]}, asked as`}>
                    <Input value={f.label} onValueChange={(v) => changeField(i, { label: v })} maxLength={GUIDE_LIMITS.label} />
                  </Field>
                  <Switch label="Required" checked={f.required} onCheckedChange={(on) => changeField(i, { required: on })} />
                  <span className="growth-form-field-moves">
                    <IconButton
                      aria-label={`Remove ${f.label}`}
                      variant="ghost"
                      onClick={() => {
                        const before = d.fields;
                        set("fields", before.filter((_, j) => j !== i));
                        toast(`${f.label} taken off the guide`, { action: { label: "Undo", onClick: () => set("fields", before) } });
                      }}
                    >
                      <Icon name="trash" />
                    </IconButton>
                  </span>
                </li>
              ))}
            </ul>
            <div className="growth-chips">
              {(Object.keys(LABELS) as Kind[]).map((k) =>
                d.fields.some((f) => f.field === k) ? null : (
                  <Button key={k} type="button" size="sm" onClick={() => set("fields", [...d.fields, { field: k, label: LABELS[k], required: false }])}>
                    <Icon name="plus" /> {LABELS[k]}
                  </Button>
                ),
              )}
            </div>
          </FormSection>

          <FormSection stacked title="The email" description="One email with the link to download it, in your company's name and colours. It goes only to the address that asked.">
            <Field label="The email's line" optional>
              <Textarea value={d.emailLine} onValueChange={(v) => set("emailLine", v)} maxLength={GUIDE_LIMITS.emailLine} rows={2} autoGrow showCount />
            </Field>
            <figure className="growth-guide-mail" aria-label="What the email says">
              <p className="growth-guide-mail-subject">{mail.subject}</p>
              <p className="growth-guide-mail-line">{d.emailLine || GUIDE_DEFAULTS.emailLine}</p>
              <span className="growth-guide-mail-button">Download the guide</span>
              <Button type="button" size="sm" variant="ghost" className="growth-guide-mail-open" onClick={() => setMailOpen(true)}>
                <Icon name="mail" /> See the whole email
              </Button>
            </figure>
          </FormSection>

          <FormSection stacked title="Newsletter" description="One of your sign-up forms' topics, offered with the guide.">
            <Field label="Offer">
              <Select value={d.formId} onChange={(e) => set("formId", e.currentTarget.value)}>
                <option value="">No newsletter</option>
                {forms.map((f) => (
                  <option key={f.formId} value={f.formId}>
                    {f.name}
                  </option>
                ))}
              </Select>
            </Field>
            {box ? (
              <div className="growth-guide-box">
                <p>
                  <b>{box.topics.join(", ")}</b>
                </p>
                <p>{d.newsletterAsk === "with" ? GUIDE_COPY.alsoGet(box.topics) : box.wording}</p>
              </div>
            ) : null}
            {box ? (
              <RadioCards
                label="How it is offered"
                value={d.newsletterAsk}
                onValueChange={(v) => set("newsletterAsk", v as GuideNewsletterAsk)}
                options={[
                  { value: "with", label: GUIDE_COPY.newsletterAsk.with.label, description: GUIDE_COPY.newsletterAsk.with.about, icon: <Icon name="mail" /> },
                  { value: "box", label: GUIDE_COPY.newsletterAsk.box.label, description: GUIDE_COPY.newsletterAsk.box.about, icon: <Icon name="square-check" /> },
                ]}
              />
            ) : null}
          </FormSection>

          <FormSection stacked title="Delivery">
            <RadioCards
              label="How people get the file once they ask"
              value={d.delivery}
              onValueChange={(v) => set("delivery", v as GuideDelivery)}
              options={[
                { value: "email", label: GUIDE_COPY.delivery.email.label, description: GUIDE_COPY.delivery.email.description, icon: <Icon name="mail" /> },
                { value: "both", label: GUIDE_COPY.delivery.both.label, description: GUIDE_COPY.delivery.both.description, icon: <Icon name="download" /> },
              ]}
            />
          </FormSection>
        </ActionForm>
      </div>

      <aside className="growth-form-preview" aria-label="Preview">
        <div className="growth-form-preview-bar">
          <span className="growth-muted">As a visitor sees it</span>
          <Segmented
            label="Preview on"
            size="sm"
            value={view}
            onValueChange={(v) => setView(v as "desktop" | "phone")}
            options={[
              { value: "desktop", label: "Desktop", icon: <Icon name="monitor" /> },
              { value: "phone", label: "Phone", icon: <Icon name="smartphone" /> },
            ]}
          />
        </div>
        <PreviewFrame html={html} title="The guide, as a visitor sees it on a page" device={view} height={760} />
        {guide.switchedOff ? <p className="growth-muted">{GUIDE_COPY.offCard}</p> : !file ? <p className="growth-muted">{GUIDE_COPY.noFileCard}</p> : null}
      </aside>

      <Drawer open={mailOpen} onClose={() => setMailOpen(false)} size="lg">
        <DrawerHeader title="The email" subtitle={`"${mail.subject}", from your default sender, to the address that asked.`} closeLabel="Close" />
        <div className="growth-sheet-body">
          <PreviewFrame html={mail.html} title="The guide's email, as the person who asked sees it" height={720} />
        </div>
      </Drawer>

      <Drawer open={picking} onClose={() => setPicking(false)} size="md">
        <DrawerHeader title="The cover" subtitle="Choose a picture, or upload one." closeLabel="Close" />
        <div className="growth-sheet-body">
          <ImageLibrary
            images={images}
            target="Pressing a picture makes it the guide's cover."
            onUploaded={(image) => setImages((list) => [image, ...list])}
            onPick={(image) => {
              set("cover", image.src);
              setPicking(false);
            }}
          />
        </div>
      </Drawer>
    </div>
  );
}
