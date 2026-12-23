import type { ReactNode } from "react";
import { Button } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { Textarea } from "@/packages/brand/react/inputs";
import "./studio.css";

export type SourceKind = "call" | "meeting" | "page" | "mention";

const SOURCE_ICON: Record<SourceKind, IconName> = { call: "phone", meeting: "video", page: "file-text", mention: "messages-square" };

export function DeskHead({ id, title = "Write an email", line = "Say what the email should say. The draft is saved for you alone, and nothing is sent." }: { id: string; title?: string; line?: string }) {
  return (
    <header className="growth-desk-head">
      <span className="growth-desk-mark" aria-hidden="true">
        <Icon name="notebook-pen" size={16} />
      </span>
      <div>
        <h2 className="growth-desk-title" id={id}>
          {title}
        </h2>
        <p className="growth-desk-line">{line}</p>
      </div>
    </header>
  );
}

export function SourceCard({ kind, title, sub, trail }: { kind: SourceKind; title: string; sub: ReactNode; trail?: ReactNode }) {
  return (
    <span className="growth-source">
      <span className="growth-source-mark" aria-hidden="true">
        <Icon name={SOURCE_ICON[kind]} size={14} />
      </span>
      <span className="growth-source-text">
        <span className="growth-source-title">{title}</span>
        <span className="growth-source-sub">{sub}</span>
      </span>
      {trail}
    </span>
  );
}

export function SourceMark({ kind }: { kind: SourceKind }) {
  return (
    <span className="growth-source-mark" aria-hidden="true">
      <Icon name={SOURCE_ICON[kind]} size={13} />
    </span>
  );
}

/** Display only: no form, nothing is asked. The line comes from the gateway's answer (`AI_WORDS`). */
export function WriteCardOff({ line }: { line: string }) {
  return (
    <section className="growth-desk" data-off aria-labelledby="growth-desk-title">
      <DeskHead id="growth-desk-title" />
      <div className="growth-desk-form">
        <Field label="What should it say?">
          <Textarea rows={4} disabled />
        </Field>
      </div>
      <div className="growth-desk-foot">
        <p className="growth-desk-off">
          <Icon name="info" size={14} />
          <span>{line}</span>
        </p>
        <Button variant="primary" disabled>
          Draft
        </Button>
      </div>
    </section>
  );
}
