"use client";

import "@/components/campaigns/emails.css";
import "@/components/emails/emails.css";
import type { ReactNode } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

export interface TemplateChoice {
  id: string;
  name: string;
  description: string;
  html: string;
}

export interface PostChoice {
  id: string;
  headline: string;
  day: ReactNode;
  cover: { src: string; alt: string } | null;
}

export interface PastChoice {
  id: string;
  name: string;
  subject: string;
  when: ReactNode;
  html: string;
}

/** A template's design is copied into the campaign, never linked. */
export function StartChoices({ action, starters, templates, past, posts = [] }: { action: Action; starters: readonly TemplateChoice[]; templates: readonly TemplateChoice[]; past: readonly PastChoice[]; posts?: readonly PostChoice[] }) {
  return (
    <ActionForm action={action} messageAt="start">
      <div className="growth-start">
        <Group title={templates.length ? "Your templates" : "Start from a design"} label="Designs">
          <Choice
            value="blank"
            press="Start blank"
            name="A blank email"
            line="Nothing but its footer. Write it in the editor."
            picture={
              <div className="growth-template-blank" aria-hidden="true">
                <Icon name="file-plus" />
              </div>
            }
          />
          {templates.map((t) => (
            <Choice key={t.id} value={`template:${t.id}`} name={t.name} line={t.description} picture={<PreviewFrame html={t.html} title={`${t.name}, as a reader would see it`} scale={0.42} height={220} className="growth-template-thumb" />} />
          ))}
          {templates.length ? null : starters.map((t) => <Choice key={t.id} value={`starter:${t.id}`} name={t.name} line={t.description} picture={<PreviewFrame html={t.html} title={`${t.name}, as a reader would see it`} scale={0.42} height={220} className="growth-template-thumb" />} />)}
        </Group>
        {templates.length && starters.length ? (
          <Group title="Starters" aside="Ready-made designs to start from." label="Starters">
            {starters.map((t) => (
              <Choice key={t.id} value={`starter:${t.id}`} name={t.name} line={t.description} picture={<PreviewFrame html={t.html} title={`${t.name}, as a reader would see it`} scale={0.42} height={220} className="growth-template-thumb" />} />
            ))}
          </Group>
        ) : null}
        {posts.length ? (
          <Group title="From a blog post" aside="Its cover, headline and words, with a button to read it on the blog." label="Blog posts">
            {posts.map((p) => (
              <Choice
                key={p.id}
                value={`post:${p.id}`}
                name={p.headline || "Untitled post"}
                line={<span>{p.day}</span>}
                picture={
                  p.cover ? (
                    // eslint-disable-next-line @next/next/no-img-element -- the image library's own address, any size
                    <img className="growth-post-cover" src={p.cover.src} alt="" loading="lazy" />
                  ) : (
                    <div className="growth-template-blank" aria-hidden="true">
                      <Icon name="file-text" />
                    </div>
                  )
                }
              />
            ))}
          </Group>
        ) : null}
        {past.length ? (
          <Group title="Like a past email" aside="Its design, subject, sender and audience, copied into a new draft." label="Past emails">
            {past.map((p) => (
              <Choice
                key={p.id}
                value={`campaign:${p.id}`}
                name={p.name}
                line={
                  <>
                    <span className="growth-template-line">{p.subject}</span>
                    <span>{p.when}</span>
                  </>
                }
                picture={<PreviewFrame html={p.html} title={`${p.name}, as it was sent`} scale={0.42} height={220} className="growth-template-thumb" />}
              />
            ))}
          </Group>
        ) : null}
      </div>
    </ActionForm>
  );
}

function Group({ title, aside, label, children }: { title: string; aside?: string; label: string; children: ReactNode }) {
  return (
    <section className="growth-emails-sec" aria-label={title}>
      <SectionHead title={title} aside={aside} />
      <ul className="growth-template-grid growth-email-cards" aria-label={label}>
        {children}
      </ul>
    </section>
  );
}

function Choice({ value, name, line, picture, press = "Start from this" }: { value: string; name: string; line?: ReactNode; picture: ReactNode; press?: string }) {
  return (
    <li className="fx-card growth-template-card growth-start-card">
      {picture}
      <div className="growth-template-words">
        <strong>{name}</strong>
        {line ? <span className="growth-muted growth-stack-tight">{line}</span> : null}
      </div>
      <Button type="submit" name="from" value={value} size="sm" aria-label={`${press}: ${name}`}>
        {press}
      </Button>
    </li>
  );
}
