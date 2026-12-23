"use client";

import { useState, type ReactNode } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { RadioGroup, Switch } from "@/packages/brand/react/Choice";
import { buttonClass, Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { CopyRow } from "@/packages/brand/react/Frame";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { SettingsSection } from "@/components/settings/Section";
import { toast } from "@/packages/brand/react/Toaster";
import type { BlogLook } from "@/lib/blog/look";
import { BLOG_LIMITS } from "@/lib/blog/words";
import "./blog.css";

type Save = (section: string, prev: ActionState, form: FormData) => Promise<ActionState>;

export interface BlogSettingsView {
  name: string;
  description: string;
  look: BlogLook;
  endFormId: string | null;
  endGuideId: string | null;
  own: string;
  domainId: string | null;
  /** Its own, or one of the company's with nothing on it yet. */
  domains: ReadonlyArray<{ id: string; host: string; state: string }>;
  where: string;
  canChoose: boolean;
  forms: ReadonlyArray<{ id: string; name: string }>;
  guides: ReadonlyArray<{ id: string; name: string }>;
  backgrounds: ReadonlyArray<{ id: string; label: string }>;
  accents: ReadonlyArray<{ id: string; label: string }>;
  feed: string;
  sitemap: string;
}

const DOMAIN_WORDS: Readonly<Record<string, string>> = { pending: "Not pointing here yet", ready: "Ready", failing: "Not reaching" };

function Section({ id, title, description, save, children, saveLabel = "Save" }: { id: string; title: string; description: ReactNode; save: Save; children: ReactNode; saveLabel?: string }) {
  return (
    <SettingsSection id={id} title={title} description={description}>
      <ActionForm
        action={save.bind(null, id)}
        onSuccess={(state) => toast(state.notice ?? "Saved.", { tone: "success" })}
        footer={
          <FormActions>
            <SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Saving…">
              {saveLabel}
            </SubmitButton>
          </FormActions>
        }
      >
        {children}
      </ActionForm>
    </SettingsSection>
  );
}

/**
 * Each section has its own Save, so a change to one part never carries another's unsaved edits with it.
 * The address is a manager's.
 */
export function BlogSettingsForms({ blog, save }: { blog: BlogSettingsView; save: Save }) {
  const [end, setEnd] = useState(blog.endFormId ? "form" : blog.endGuideId ? "guide" : "none");
  const look = blog.look;
  return (
    <div className="growth-blog-settings">
      <Section id="name" title="Name and description" description="The heading of the blog's front page, its link card and the feed's title." save={save}>
        <Field label="Name" required>
          <Input name="name" defaultValue={blog.name} maxLength={BLOG_LIMITS.name} />
        </Field>
        <Field label="Line under the name" optional hint="On the front page, in search results, and as the feed's description.">
          <Textarea name="description" defaultValue={blog.description} rows={2} maxLength={BLOG_LIMITS.description} />
        </Field>
      </Section>

      {blog.canChoose ? (
        <Section id="address" title="Address" description="Where readers find the blog. An address of your own serves the blog alone, never pages." save={save}>
          <RadioGroup
            legend="The blog's address"
            name="domainId"
            defaultValue={blog.domainId ?? ""}
            options={[
              { value: "", label: "This app's own address", description: <span className="growth-blog-address-own">{blog.own}</span> },
              ...blog.domains.map((d) => ({ value: d.id, label: d.host, description: DOMAIN_WORDS[d.state] ?? d.state })),
            ]}
          />
          <p className="growth-blog-note">
            {blog.domains.length ? "Only an address with no pages on it can take the blog." : "Add an address of your own, such as blog.yourcompany.com, on Settings, Websites."}
          </p>
        </Section>
      ) : (
        <SettingsSection id="address" title="Address" description="Where readers find the blog.">
          <CopyRow label="The blog's address" value={blog.where} hint="A manager chooses the blog's address." />
        </SettingsSection>
      )}

      <Section id="look" title="Look" description="Every post and the front page wear it, with your company's name, logo and colour." save={save}>
        <Field label="Background">
          <Select name="background" defaultValue={look.background} search={false}>
            {blog.backgrounds.map((b) => (
              <option key={b.id} value={b.id}>
                {b.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Colour" hint="Links, buttons and the menu's mark.">
          <Select name="accent" defaultValue={look.accent} search={false}>
            {blog.accents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </Select>
        </Field>
        <RadioGroup
          legend="Type"
          name="type"
          orientation="horizontal"
          defaultValue={look.type}
          options={[
            { value: "sans", label: "A clean font" },
            { value: "serif", label: "A classic font" },
          ]}
        />
        <Switch name="header" defaultChecked={look.header.show} label="Show the header" description="Your logo, or your company's name, and the menu of categories." />
      </Section>

      <Section id="footer" title="Footer" description="Under every post. Your company's name is always there." save={save}>
        <Field label="Words" optional>
          <Textarea name="footerWords" defaultValue={look.footer.words} rows={2} maxLength={300} placeholder="A line of your own: opening hours, a phone number, where to find you." />
        </Field>
        <Field label="Privacy notice link" optional hint="An https address. A post that takes sign-ups needs one.">
          <Input name="privacyUrl" type="url" defaultValue={look.footer.privacyUrl} placeholder="https://www.example.com/privacy" />
        </Field>
        <Switch name="footerAddress" defaultChecked={look.footer.address} label="Show the company's postal address" />
      </Section>

      <Section id="end" title="End of every post" description="What a reader is offered when they reach the end of any post." save={save}>
        <RadioGroup
          legend="Offer"
          name="end"
          value={end}
          onValueChange={(v) => setEnd(String(v))}
          options={[
            { value: "none", label: "Nothing" },
            { value: "form", label: "A sign-up form", description: "Get the next one by email.", disabled: blog.forms.length === 0 },
            { value: "guide", label: "A guide", description: blog.guides.length ? "A file they get by email." : "You have no guides yet.", disabled: blog.guides.length === 0 },
          ]}
        />
        {end === "form" ? (
          <Field label="Form">
            <Select name="endFormId" defaultValue={blog.endFormId ?? blog.forms[0]?.id ?? ""} search={false}>
              {blog.forms.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        {end === "guide" ? (
          <Field label="Guide">
            <Select name="endGuideId" defaultValue={blog.endGuideId ?? blog.guides[0]?.id ?? ""} search={false}>
              {blog.guides.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
      </Section>

      <Section id="feed" title="Feed" description="Feed readers and services that turn a feed into email follow the blog here." save={save}>
        <RadioGroup
          legend="Each post in the feed"
          name="feed"
          defaultValue={look.feed}
          options={[
            { value: "full", label: "The whole post", description: "Readers read it in their feed reader." },
            { value: "summary", label: "The standfirst and a link", description: "Readers come to the blog to read on." },
          ]}
        />
        <CopyRow label="The feed's address" value={blog.feed} />
      </Section>

      <Section id="search" title="Search engines" description="A post can also be kept out on its own, in its settings." save={save}>
        <Switch name="index" defaultChecked={look.index} label="Let search engines list the blog" />
        <CopyRow label="The sitemap's address" value={blog.sitemap} hint="Search engines read it to find every post." />
      </Section>
    </div>
  );
}
