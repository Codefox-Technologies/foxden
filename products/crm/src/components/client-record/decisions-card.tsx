"use client";

import { useRecordWords } from "@/components/record-words";
import { useTranslations } from "next-intl";
import { useId, useRef, type ReactNode } from "react";
import { Gavel, Plus } from "lucide-react";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { Person } from "@brand/react/Avatar";
import { EmptyState } from "@brand/react/feedback";
import { Field, Input, Select, Textarea } from "@brand/react/controls";
import { ModalFooter } from "@/components/modal";
import { Popup } from "@/components/popup";
import { RecordCard } from "@/components/record/parts";
import { Badge, formatDate } from "@/components/ui";
import { recordDecisionAction } from "@/app/(crm)/client-record-actions";
import type { DecisionItem, Option } from "./data";

/**
 * The Decisions card: what a person decided that no fact settles, in their words,
 * with who decided, when, where it was said and why. A later decision on a
 * topic replaces the earlier one, which folds away under Replaced; on an
 * opportunity the company's and every client's decisions stand beside its
 * own, each saying which it is.
 */

type Scope = DecisionItem["scope"];

const SCOPE_WORDS: Record<Scope, string> = {
  deal: "This opportunity",
  company: "The whole company",
  global: "Every client",
};

/** A decision recorded somewhere other than the record being looked at says where. */
function scopeBadge(scope: Scope, page: "company" | "deal", w: (text: string) => string) {
  if (page === "deal" && scope === "company") return <Badge tone="outline">The company's</Badge>;
  if (page === "company" && scope === "deal") return <Badge tone="outline">{w("An opportunity's")}</Badge>;
  if (scope === "global") return <Badge tone="accent">Every client</Badge>;
  return null;
}

function DecisionRow({ item, page }: { item: DecisionItem; page: "company" | "deal" }) {
  const w = useRecordWords();
  return (
    <li className="px-5 py-3.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {item.topics.map((t) => (
          <Badge key={t.value} tone="outline">
            {t.label}
          </Badge>
        ))}
        {scopeBadge(item.scope, page, w)}
      </div>
      <p className="mt-1.5 text-sm break-words whitespace-pre-wrap">{item.decision}</p>
      {item.reason ? <p className="mt-1 text-xs break-words whitespace-pre-wrap text-muted-foreground">Why: {item.reason}</p> : null}
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <Person name={item.decidedBy} size="xs" />
        <span>{formatDate(item.decidedAt)}</span>
        {item.sourceHref ? (
          <a href={item.sourceHref} target="_blank" rel="noopener noreferrer nofollow" className="truncate font-medium text-accent-700 hover:underline">
            Where it was said
          </a>
        ) : item.source ? (
          <span className="truncate" title={item.source}>
            {item.source}
          </span>
        ) : null}
        {item.recordedByName && item.recordedByName !== item.decidedBy ? <span>Recorded by {item.recordedByName}</span> : null}
      </div>
    </li>
  );
}

export function DecisionsCard({
  subject,
  page,
  items,
  topics,
  editTopics,
  members,
  me,
}: {
  /** The record a new decision is recorded on. Null when it cannot hold one (an opportunity with no company). */
  subject: { companyId?: string; dealId?: string } | null;
  page: "company" | "deal";
  items: DecisionItem[];
  topics: Option[];
  /** An admin's "Edit list…" for the topics, at the top of the form that picks them. */
  editTopics?: ReactNode;
  /** Members' names, offered as who decided. */
  members: string[];
  /** The signed-in person, who decided unless somebody else is named. */
  me: string;
}) {
  // The record words are the workspace's (the catalogue is renamed per request).
  const tr = useTranslations("clientRecord");
  const current = items.filter((d) => d.current);
  const replaced = items.filter((d) => !d.current);
  return (
    <RecordCard
      id="decisions"
      title="Decisions"
      head={
        subject ? (
          <>
            {current.length > 0 ? <span className="text-xs tabular-nums text-muted-foreground">{current.length}</span> : null}
            <Popup
              icon={<Plus className="size-3.5" aria-hidden />}
              label="Add a decision"
              title="Record a decision"
              description="What a person decided, in their words. A later decision on the same topic replaces this one, which is kept."
              dialogSize="lg"
            >
              <>
                {/* Outside the form: the list editor has forms of its own. */}
                {editTopics ? <div className="mb-1 flex justify-end">{editTopics}</div> : null}
                <DecisionForm subject={subject} page={page} topics={topics} members={members} me={me} />
              </>
            </Popup>
          </>
        ) : undefined
      }
    >
      {current.length === 0 ? (
        <div className="px-5 py-4">
          <EmptyState
            bare
            headingLevel={3}
            icon={Gavel}
            title="No decisions yet"
            hint={
              subject
                ? "Record what was decided (a price, the team, what never to say) so everyone, and every agent, works from it."
                : tr("decisionsNeedCompany")
            }
          />
        </div>
      ) : (
        <ul className="divide-y divide-border/60">
          {current.map((item) => (
            <DecisionRow key={item.id} item={item} page={page} />
          ))}
        </ul>
      )}
      {replaced.length > 0 ? (
        <details className="border-t border-border/60 px-5 py-3">
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground">No longer in force ({replaced.length})</summary>
          <ul className="mt-2 divide-y divide-border/60 opacity-80">
            {replaced.map((item) => (
              <DecisionRow key={item.id} item={item} page={page} />
            ))}
          </ul>
        </details>
      ) : null}
    </RecordCard>
  );
}

function DecisionForm({
  subject,
  page,
  topics,
  members,
  me,
}: {
  subject: { companyId?: string; dealId?: string };
  page: "company" | "deal";
  topics: Option[];
  members: string[];
  me: string;
}) {
  const w = useRecordWords();
  const [state, action, pending] = useActionState(recordDecisionAction.bind(null, subject), {});
  const ref = useRef<HTMLFormElement>(null);
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(ref, pending, state.error, toastWords("decisionRecorded"));
  const listId = useId();
  const scopes: Scope[] = page === "deal" ? ["deal", "company", "global"] : ["company", "global"];
  return (
    <form ref={ref} action={action} className="space-y-3">
      <Field label="Decision" hint="In the words it was made in.">
        <Textarea name="decision" rows={3} maxLength={4000} required data-autofocus />
      </Field>
      <fieldset className="space-y-1.5">
        <legend className="fx-label">Topics</legend>
        <div className="flex flex-wrap gap-1.5">
          {topics.map((t) => (
            <label key={t.value} className="fx-press inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-xs has-[:checked]:border-[var(--fx-accent)] has-[:checked]:bg-[var(--fx-accent-soft)]">
              <input type="checkbox" name="topics" value={t.value} className="size-3.5" />
              {t.label}
            </label>
          ))}
        </div>
        <p className="fx-hint">None picked files it under Other.</p>
      </fieldset>
      <Field label="Who decided" hint="A member, or the name of somebody outside the workspace. Only a person decides.">
        <Input name="decidedBy" defaultValue={me} list={listId} maxLength={200} required />
      </Field>
      <datalist id={listId}>
        {members.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <Field label="Applies to">
        <Select name="scope" defaultValue={scopes[0]}>
          {scopes.map((s) => (
            <option key={s} value={s}>
              {w(SCOPE_WORDS[s])}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Why" hint="The reason, when one was given.">
        <Textarea name="reason" rows={2} maxLength={4000} />
      </Field>
      <Field label="Where it was said" hint="A link, a call and the time in it, or a document's version.">
        <Input name="source" maxLength={1000} />
      </Field>
      <ModalFooter label="Record the decision" pending={pending} error={state.error} />
    </form>
  );
}
