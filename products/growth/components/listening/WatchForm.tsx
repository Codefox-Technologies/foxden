"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Checkbox } from "@/packages/brand/react/Choice";
import { buttonClass } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Input } from "@/packages/brand/react/inputs";
import { Tag } from "@/packages/brand/react/Marks";
import { hasServiceMark, ServiceMark } from "@/packages/brand/react/ServiceMark";
import { MultiSelect, TagInput } from "@/packages/brand/react/TagInput";
import { toast } from "@/packages/brand/react/Toaster";
import { NetworkMark } from "@/components/moments/NetworkMarks";
import { OneOf } from "./OneOf";
import { TERM_HUE } from "./WatchList";
import type { ToInbox, WatchKind } from "@/lib/db/schema/listening";
import type { SocialNetworkId } from "@/lib/db/schema/social";
import { termText } from "@/lib/listening/match";
import { parseTerms, TERM_KIND_WORDS, WATCH_LIMITS } from "@/lib/listening/terms";
import { TO_INBOX_DEFAULT, TO_INBOX_WORDS, WATCH_COPY, WATCH_KINDS, WATCH_REFUSE } from "@/lib/listening/words";
import "./watch.css";

export type WatchFormState = ActionState & { href?: string };

export interface WatchValues {
  kind: WatchKind;
  name: string;
  terms: string[];
  ruleOut: string[];
  accountIds: string[];
  languages: string[];
  sources: string[];
  toInbox: ToInbox;
  inboxIntents?: string[];
}

export interface WatchChoices {
  accounts: Array<{ id: string; network: string; handle: string }>;
  sources: Array<{ id: string; label: string }>;
  languages: Array<{ value: string; label: string }>;
  /** Off, an item set to only unhappy ones waits for a person's mood, and the form says so. */
  intents: string[];
  aiReads: boolean;
}

export function WatchForm({
  values,
  choices,
  save,
  readOnly,
  submitLabel,
  aside,
  foot,
}: {
  values: WatchValues;
  choices: WatchChoices;
  save: (prev: WatchFormState, form: FormData) => Promise<WatchFormState>;
  readOnly: boolean;
  submitLabel: string;
  aside?: ReactNode;
  foot?: ReactNode;
}) {
  const router = useRouter();
  const [kind, setKind] = useState<WatchKind>(values.kind);
  const [terms, setTerms] = useState<string[]>(values.terms);
  const [toInbox, setToInbox] = useState<ToInbox>(values.toInbox);
  const [toInboxTouched, setToInboxTouched] = useState(false);
  // Typed in a word field but not yet made a token (no Enter): posted too, so Save never drops it. The
  // library's TagInput keeps typed text only in its box.
  const [typedTerm, setTypedTerm] = useState("");
  const [typedRuleOut, setTypedRuleOut] = useState("");
  // Said on its own field before anything is sent; the server refuses it too.
  const [nameError, setNameError] = useState<string | null>(null);
  // Said only where it differs from what was typed (a bare phrase gains its quotes, an address loses its
  // https).
  const parsed = useMemo(
    () => parseTerms([...terms, typedTerm]).filter((t) => ![...terms, typedTerm].some((raw) => raw.normalize("NFKC").trim().replace(/\s+/gu, " ") === termText(t))),
    [terms, typedTerm],
  );
  return (
    <div className="growth-watch-form" data-aside={aside ? "" : undefined}>
      <div className="growth-watch-form-main">
        <ActionForm
          action={save}
          onSubmit={(event) => {
            const field = event.currentTarget.elements.namedItem("name") as HTMLInputElement | null;
            if (field && !field.value.trim()) {
              event.preventDefault();
              setNameError(WATCH_REFUSE.name);
              field.focus();
            }
          }}
          onSuccess={(state) => {
            if (state.href) router.push(state.href);
            else {
              toast(state.notice ?? WATCH_COPY.saved, { tone: "success" });
              router.refresh();
            }
          }}
          footer={
            readOnly ? undefined : (
              <FormActions>
                {foot}
                <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">
                  {submitLabel}
                </SubmitButton>
              </FormActions>
            )
          }
        >
          <input type="hidden" name="fields_shown" value={["kind", "name", "terms", "rule_out", "languages", "sources", "to_inbox", ...(kind === "company" ? ["account_ids"] : [])].join(",")} />
          <fieldset className="fx-fieldset growth-stack" disabled={readOnly}>
            <OneOf
              label="Kind"
              name="kind"
              value={kind}
              onValueChange={(v) => {
                setKind(v as WatchKind);
                if (!toInboxTouched) setToInbox(TO_INBOX_DEFAULT[v as WatchKind]);
              }}
              options={WATCH_KINDS.map((k) => ({ value: k.kind, label: k.choice }))}
            />
            <Field label="Name" required error={nameError ?? undefined}>
              <Input name="name" defaultValue={values.name} maxLength={WATCH_LIMITS.name} required={false} aria-required="true" onChange={() => setNameError(null)} />
            </Field>
            <Field label="Words that count" hint={WATCH_COPY.termsHint}>
              <TagInput
                name="terms"
                defaultValue={values.terms}
                max={WATCH_LIMITS.wordsPerItem}
                onValueChange={(v) => {
                  setTerms(v);
                  setTypedTerm("");
                }}
                onChange={(e) => setTypedTerm(e.currentTarget.value)}
              />
            </Field>
            {typedTerm.trim() ? <input type="hidden" name="terms" value={typedTerm} /> : null}
            {parsed.length ? (
              <div className="growth-watch-preview" aria-label="How each word is read">
                {parsed.map((t) => (
                  <Tag key={`${t.t}:${t.v}`} size="sm" variant="plain" hue={TERM_HUE[t.t]}>
                    {termText(t)} <span className="growth-watch-preview-kind">{TERM_KIND_WORDS[t.t]}</span>
                  </Tag>
                ))}
              </div>
            ) : null}
            <Field label="Words that never count" hint={WATCH_COPY.ruleOutHint}>
              <TagInput name="rule_out" defaultValue={values.ruleOut} max={WATCH_LIMITS.ruleOuts} onValueChange={() => setTypedRuleOut("")} onChange={(e) => setTypedRuleOut(e.currentTarget.value)} />
            </Field>
            {typedRuleOut.trim() ? <input type="hidden" name="rule_out" value={typedRuleOut} /> : null}
            {kind === "company" && choices.accounts.length ? (
              <Field label="The company's own accounts" hint={WATCH_COPY.accountsHint}>
                <div className="growth-watch-accounts">
                  {choices.accounts.map((a) => (
                    <span key={a.id} className="growth-watch-account">
                      <Checkbox name="account_ids" value={a.id} defaultChecked={values.accountIds.includes(a.id)} label={
                          <span className="growth-watch-account-label">
                            {hasServiceMark(a.network) ? <ServiceMark service={a.network} size={16} /> : <NetworkMark channel={a.network as SocialNetworkId} size="sm" />}
                            {a.handle}
                          </span>
                        } />
                    </span>
                  ))}
                </div>
              </Field>
            ) : null}
            <Field label="Languages" hint={WATCH_COPY.languagesHint}>
              <MultiSelect name="languages" defaultValue={values.languages} options={choices.languages} allowCustom={false} />
            </Field>
            <Field label="Sources" hint={WATCH_COPY.sourcesHint}>
              <MultiSelect name="sources" defaultValue={values.sources} options={choices.sources.map((s) => ({ value: s.id, label: s.label }))} allowCustom={false} />
            </Field>
            <OneOf
              label="Where its mentions go"
              name="to_inbox"
              hint={toInbox === "unhappy" && !choices.aiReads ? WATCH_COPY.unhappyNeedsAi : undefined}
              value={toInbox}
              onValueChange={(v) => {
                setToInbox(v as ToInbox);
                setToInboxTouched(true);
              }}
              options={(Object.keys(TO_INBOX_WORDS) as ToInbox[]).map((v) => ({ value: v, label: TO_INBOX_WORDS[v].choice }))}
            />
            {toInbox === "intents" ? (
              <Field label="Intents to send to the inbox" hint={!choices.intents.length ? "Add intents in Settings, Listening first." : choices.aiReads ? "Only mentions the AI reads and matches can enter by this rule." : "AI reading is off. This rule cannot send mentions until you enable AI in Settings, Listening."}>
                <MultiSelect name="inbox_intents" defaultValue={values.inboxIntents ?? []} options={choices.intents.map(value => ({ value, label: value }))} allowCustom={false} />
              </Field>
            ) : null}
          </fieldset>
        </ActionForm>
        {readOnly ? foot : null}
      </div>
      {aside ? <aside className="growth-watch-form-aside">{aside}</aside> : null}
    </div>
  );
}
