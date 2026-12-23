"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import NextLink from "next/link";
import { ActionForm, refused } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Segmented } from "@/packages/brand/react/Filter";
import { NetworkMark } from "@/components/moments/NetworkMarks";
import type { NetworkId } from "@/lib/social/networks/types";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Field } from "@/packages/brand/react/Form";
import { Fieldset } from "@/packages/brand/react/FormLayout";
import { Textarea } from "@/packages/brand/react/inputs";
import type { DraftActionState } from "@/app/(app)/studio/actions";
import { DRAFT_LIMITS, WORDS_COPY } from "@/lib/studio/words";
import { useAttempt } from "./attempt";
import { DeskHead, SourceCard, type SourceKind } from "./Desk";
import { useSeenFirst } from "./sighting";
import "./studio.css";

/** Customers' words shown before "Show more". */
const QUOTES_SHOWN = 3;

export interface StartOption {
  value: string;
  label: string;
}

export function WriteCard({
  action,
  starts,
  picked = [],
  quotes = [],
  defaultStart,
  inbox,
  postAction,
  accounts = [],
  extra,
}: {
  action: (prev: DraftActionState, form: FormData) => Promise<DraftActionState>;
  postAction?: (prev: DraftActionState, form: FormData) => Promise<DraftActionState>;
  /** The company's, and the person's own. */
  accounts?: Array<{ id: string; label: string; network: NetworkId; /** The network's own name ("WhatsApp Channel"), for its logo. */ networkName?: string; /** A connection that must be made again before a post can go there. */ broken?: boolean }>;
  /** By value: its label and the form it draws. */
  extra?: Array<{ value: string; label: string; form: ReactNode }>;
  starts: { templates: StartOption[]; campaigns: StartOption[] };
  /** Each with where Remove leads. */
  picked?: Array<{ id: string; title: string; sub: string; removeHref: string; kind?: SourceKind }>;
  /** Only words the customer agreed to (`testimonialUse`): a draft quotes up to three, as they are. */
  quotes?: Array<{ id: string; words: string; by: string }>;
  defaultStart?: string;
  /** Foxden Admin's suite inbox: the browser lets Admin see it before a draft reads material as the person. */
  inbox?: string;
}) {
  const router = useRouter();
  const [kind, setKind] = useState("email");
  const [zone, setZone] = useState("");
  const [allQuotes, setAllQuotes] = useState(false);
  useEffect(() => setZone(Intl.DateTimeFormat().resolvedOptions().timeZone), []);
  const { attempt, renew, answered } = useAttempt();
  const seenFirst = useSeenFirst(inbox);
  // Other material picked is another ask.
  const pickedKey = picked.map((m) => m.id).join(",");
  useEffect(() => renew(), [pickedKey, renew]);
  return (
    <section className="growth-desk" aria-labelledby="growth-desk-title">
      <DeskHead id="growth-desk-title" {...(postAction || extra?.length ? { title: "Write with the studio", line: "Only you see a draft until you use it. Nothing is sent." } : {})} />
      {postAction || extra?.length ? (
        <Segmented
          label="What do you want to make?"
          value={kind}
          onValueChange={(v) => {
            setKind(v);
            renew();
          }}
          options={[{ value: "email", label: "Email" }, ...(postAction ? [{ value: "post", label: "Post" }] : []), ...(extra ?? []).map((e) => ({ value: e.value, label: e.label }))]}
        />
      ) : null}
      {extra?.find((e) => e.value === kind)?.form ?? (
      <ActionForm
        key={kind}
        action={kind === "post" && postAction ? postAction : action}
        onSubmit={seenFirst}
        onSuccess={(state) => {
          answered(state);
          if (state.href) router.push(state.href);
        }}
        onError={(state) => {
        refused(state);
        answered(state);
      }}
        footer={
          <div className="growth-desk-foot">
            <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Drafting, about half a minute…">
              Draft
            </SubmitButton>
          </div>
        }
      >
        {/* Changing what is asked makes it a new ask. */}
        <div className="growth-desk-form" onChange={renew}>
          <input type="hidden" name="attempt" value={attempt} />
          {/*
           * With customers' words to quote, the words alone make a draft (with no AI), so the brief is not
           * required.
           */}
          <Field label="What should it say?" required={!quotes.length} hint="Facts it lacks come back as [placeholders].">
            <Textarea name="brief" rows={4} autoGrow maxRows={14} maxLength={DRAFT_LIMITS.brief} showCount />
          </Field>
          {picked.length ? (
            <div className="growth-desk-from">
              <span className="growth-desk-from-label">{`It reads ${picked.length === 1 ? "this" : `these ${picked.length}`}, as you may see ${picked.length === 1 ? "it" : "them"} now`}</span>
              <ul className="growth-desk-sources" aria-label="Material it reads">
                {picked.map((m) => (
                  <li key={m.id}>
                    <SourceCard
                      kind={m.kind ?? "page"}
                      title={m.title}
                      sub={m.sub}
                      trail={
                        <NextLink className={buttonClass({ variant: "ghost", size: "sm" })} href={m.removeHref} aria-label={`Remove ${m.title}`}>
                          Remove
                        </NextLink>
                      }
                    />
                  </li>
                ))}
              </ul>
              {picked.map((m) => (
                <input key={m.id} type="hidden" name="material_id" value={m.id} />
              ))}
            </div>
          ) : null}
          {kind === "post" ? (
            <Fieldset legend="Where it goes">
              <input type="hidden" name="time_zone" value={zone} />
              {accounts.length ? (
                <ul className="growth-desk-quotes">
                  {accounts.map((a) => (
                    <li key={a.id} className="growth-desk-quote">
                      <Checkbox name="account_id" value={a.id} label={<span className="growth-inline-mark"><NetworkMark channel={a.network} size="sm" named={a.networkName} /> {a.label}</span>} description={a.broken ? "Needs reconnecting: a post cannot go here until it is." : undefined} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="growth-muted">No account connected. Add one in Settings.</p>
              )}
            </Fieldset>
          ) : (
          <Field label="Start from" hint="A past email or a template.">
            <Select name="start" defaultValue={defaultStart ?? ""}>
              <option value="">Nothing</option>
              {starts.campaigns.length ? (
                <optgroup label="Past emails">
                  {starts.campaigns.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </optgroup>
              ) : null}
              {starts.templates.length ? (
                <optgroup label="Templates">
                  {starts.templates.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </optgroup>
              ) : null}
            </Select>
          </Field>
          )}
          {quotes.length ? (
            <Fieldset legend={WORDS_COPY.quoteLabel} hint="Only words a customer agreed to are offered.">
              <ul className="growth-desk-quotes">
                {quotes.map((q, i) => (
                  <li key={q.id} className="growth-desk-quote" hidden={!allQuotes && i >= QUOTES_SHOWN}>
                    <Checkbox name="testimonial_id" value={q.id} label={`“${q.words.length > 140 ? `${q.words.slice(0, 139)}…` : q.words}”`} description={q.by} />
                  </li>
                ))}
              </ul>
              {quotes.length > QUOTES_SHOWN ? (
                <span>
                  <Button type="button" variant="ghost" size="sm" className="growth-desk-more" aria-expanded={allQuotes} onClick={() => setAllQuotes((v) => !v)}>
                    <Icon name={allQuotes ? "chevron-up" : "chevron-down"} size={14} />
                    {allQuotes ? "Show fewer" : `Show ${quotes.length - QUOTES_SHOWN} more`}
                  </Button>
                </span>
              ) : null}
            </Fieldset>
          ) : null}
        </div>
      </ActionForm>
      )}
    </section>
  );
}
