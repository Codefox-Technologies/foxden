import type { Actor } from "@/lib/access/actor";
import { listEmailTemplates } from "@/lib/cfg/secrets";
import { withReadSnapshot } from "@/lib/db/tx";
import { EmptyState } from "@/packages/brand/react/feedback";
import { InboundForm } from "../InboundForm";
import { CfgItem } from "@/components/config/CfgItem";
import { Mail } from "lucide-react";
import { ChordTextarea } from "@/components/ui/ChordTextarea";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";

/** Each is immutable: a change is a new one. */
export async function EmailTemplates({ actor }: { actor: Actor }) {
  const templates = await withReadSnapshot((tx) => listEmailTemplates(tx, actor));
  return (
    <section id="emails" className="sx-cfg-section" aria-labelledby="email-templates">
      <h2 id="email-templates">Emails</h2>
      {templates.length === 0 && <EmptyState bare headingLevel={3} title="No emails yet" hint="Write one for an automation to send." />}
      {templates.map((t) => (
        <CfgItem key={t.id} as="article" level={3} label={`Email ${t.name}`} icon={Mail} title={t.name} tags={[t.key]}
          summary={<>Subject: {t.subject}</>} editLabel="Read"
          edit={<pre className="wl-mono sx-cfg-pre">{t.body}</pre>} />
      ))}
      <details className="sx-cfg-item-more">
        <summary>New email</summary>
        <InboundForm action="create_email_template" label="New email" submit="Create email">
          <Field label="Name"><Input name="name" required maxLength={200} placeholder="Visit booked" /></Field>
          <Field label="Key" optional><Input name="key" pattern="[a-z][a-z0-9_]{0,62}" placeholder="made from the name" /></Field>
          <Field label="Subject"><Input name="subject" required maxLength={500} placeholder="Your visit on {{record.due}}" /></Field>
          <label className="wl-form-q">Body<ChordTextarea className="fx-input" name="body" required rows={8} placeholder={"Hello,\n\nWe'll be with you on {{record.due}}."} /></label>
          <p className="wl-muted">An email can&apos;t be edited once made: to change one, write a new one and point the automation at it.</p>
        </InboundForm>
      </details>
    </section>
  );
}
