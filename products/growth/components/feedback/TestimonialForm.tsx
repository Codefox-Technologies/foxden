"use client";

import { useState } from "react";
import { RadioGroup } from "@/packages/brand/react/Choice";
import { Field } from "@/packages/brand/react/Form";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { ScreenCheck, ScreenSubmit } from "@/packages/brand/react/ScreenField";
import type { NameAs } from "@/lib/db/schema";
import { NAME_AS_COPY, TESTIMONIAL_COPY, TESTIMONIAL_LIMITS } from "@/lib/feedback/words";

function shown(name: string, nameAs: NameAs): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (nameAs === "none" || parts.length === 0) return "No name";
  if (nameAs === "initial" && parts.length > 1) return `${parts[0]} ${parts[parts.length - 1]!.charAt(0).toUpperCase()}.`;
  return parts.join(" ");
}

/** It posts natively to `action` (no script needed); the agreement must be ticked. */
export function TestimonialForm({
  action,
  issued,
  prompt,
  agreement,
  defaults,
  missing,
}: {
  action: string;
  /**
   * The page's own token for this form (`issue(link, "agree", agreement)`): the link alone agrees to
   * nothing.
   */
  issued: string;
  prompt: string;
  agreement: string;
  defaults: { text: string; name: string; detail: string; nameAs: NameAs };
  missing: boolean;
}) {
  const [name, setName] = useState(defaults.name);
  return (
    <form method="post" action={action} className="growth-signup-form">
      <input type="hidden" name="action" value="save" />
      <input type="hidden" name="issued" value={issued} />
      <Field label={prompt} required>
        <Textarea name="text" defaultValue={defaults.text} maxLength={TESTIMONIAL_LIMITS.text} showCount rows={5} autoGrow required />
      </Field>
      <Field label="Your name">
        <Input size="touch" name="name" value={name} onChange={(e) => setName(e.currentTarget.value)} maxLength={TESTIMONIAL_LIMITS.name} autoComplete="name" />
      </Field>
      <RadioGroup
        name="nameAs"
        legend="Show your name as"
        defaultValue={defaults.nameAs}
        options={(["full", "initial", "none"] as const).map((v) => ({ value: v, label: name.trim() ? shown(name, v) : NAME_AS_COPY[v] }))}
      />
      <Field label="A line under your name" hint="Your company or your role, if you like." optional>
        <Input size="touch" name="detail" defaultValue={defaults.detail} maxLength={TESTIMONIAL_LIMITS.detail} autoComplete="organization" />
      </Field>
      <ScreenCheck name="agree" label={<span className="growth-signup-consent-words">{agreement}</span>} missing={TESTIMONIAL_COPY.agreeMissing} error={missing ? TESTIMONIAL_COPY.agreeMissing : null} />
      <ScreenSubmit pendingLabel="Sending…">Send</ScreenSubmit>
    </form>
  );
}
