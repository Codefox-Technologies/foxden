"use client";

import { useRef } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import { addDealContactAction, removeDealContactAction } from "../actions";
import type { DealContactOption } from "@/modules/deals/contacts";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { buttonClass, Select } from "@brand/react/controls";
import { Person } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { confirmOptions } from "@brand/react/overlay";
import { RowActions } from "@brand/react/RowActions";
import { Popup } from "@/components/popup";
import { ModalFooter } from "@/components/modal";

/** The panel's own slice of the query string, and the scroll target it comes back to: the People card's id. */
const SEARCH_PARAM = "dcq";
const PEOPLE_ANCHOR = "also-on";

interface PanelContact {
  contactId: string;
  name: string;
  jobTitle: string | null;
  email: string | null;
  leadId: string | null;
}

interface DealPeopleLabels {
  alsoOn: string;
  add: string;
  addTitle: string;
  choose: string;
  save: string;
  remove: string;
  removeConfirm: string;
  empty: string;
  sameCompany: string;
  everyoneElse: string;
  search: string;
  searchGo: string;
  truncated: string;
  noMatch: string;
}

/**
 * The "+" Bastian drew on the CONTACT card.
 *
 * "Kofi and Tomas sat with us, I converted Kofi into an opportunity and want
 * to do the same with Tomas but don't want my stats saying there's two
 * opportunities."
 *
 * So the extra people live under the main contact rather than in a second
 * opportunity. Adding a lead here converts it onto THIS deal — it leaves the
 * open-leads queue, and the funnel counts one opportunity, not two. The add
 * form opens in a dialog from the People card's head.
 */
export function AddDealPerson({
  dealId,
  options,
  search,
  truncated,
  labels,
}: {
  dealId: string;
  options: DealContactOption[];
  /** What the list was narrowed by, echoed back so the box keeps what you typed. */
  search: string;
  truncated: boolean;
  labels: DealPeopleLabels;
}) {
  return (
    // A search arrives as a fresh page render, so the dialog comes back open on
    // the results you asked for.
    <Popup label={labels.add} icon={<Plus className="size-3.5" aria-hidden />} title={labels.addTitle} defaultOpen={Boolean(search)}>
      <AddPersonForm dealId={dealId} options={options} search={search} truncated={truncated} labels={labels} />
    </Popup>
  );
}

function AddPersonForm({
  dealId,
  options,
  search,
  truncated,
  labels,
}: {
  dealId: string;
  options: DealContactOption[];
  search: string;
  truncated: boolean;
  labels: DealPeopleLabels;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState(
    (prev: { error?: string }, formData: FormData) => addDealContactAction(dealId, prev, formData),
    {},
  );
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("personAdded"));
  const here = options.filter((o) => o.sameCompany);
  const elsewhere = options.filter((o) => !o.sameCompany);
  return (
    <div className="space-y-3">
      {/* Ordering puts the right company on top; it cannot put everyone in a
          200-row <select>. This goes back to the database for the name you
          type, as a plain GET, and comes back to this card. */}
      <form method="get" action={`#${PEOPLE_ANCHOR}`} className="flex gap-1.5">
        <input
          type="search"
          name={SEARCH_PARAM}
          defaultValue={search}
          placeholder={labels.search}
          aria-label={labels.search}
          className="fx-input min-w-0 flex-1"
        />
        <button type="submit" className={buttonClass()}>
          {labels.searchGo}
        </button>
      </form>
      <form ref={formRef} action={action} className="space-y-3">
        <Select name="pick" defaultValue="" required aria-label={labels.choose} data-autofocus>
          <option value="" disabled>
            {labels.choose}
          </option>
          {/* Same company first — that is who you are looking for — but never
              the only option: a colleague whose company was recorded
              differently, or not at all, still has to be reachable. */}
          {here.length > 0 ? (
            <optgroup label={labels.sameCompany}>
              {here.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </optgroup>
          ) : null}
          {elsewhere.length > 0 ? (
            <optgroup label={labels.everyoneElse}>
              {elsewhere.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </optgroup>
          ) : null}
        </Select>
        {/* A cut list says so. Silently dropping the person being looked for is
            how the picker looked broken rather than full. */}
        {options.length === 0 ? (
          <p className="text-xs text-muted-foreground/80">{labels.noMatch}</p>
        ) : truncated ? (
          <p className="text-xs text-muted-foreground/80">{labels.truncated}</p>
        ) : null}
        <ModalFooter label={labels.save} error={state.error} />
      </form>
    </div>
  );
}

/** Everyone else on the opportunity, each with a way off it. */
export function DealPeopleList({ dealId, people, labels }: { dealId: string; people: PanelContact[]; labels: DealPeopleLabels }) {
  const tc = useTranslations("common");
  if (people.length === 0) return <p className="text-xs text-muted-foreground/70">{labels.empty}</p>;
  return (
    <ul className="space-y-3">
      {people.map((p) => (
        <li key={p.contactId} className="flex items-start justify-between gap-2">
          <Person
            name={p.name}
            hue={personHue(p.contactId)} person={p.contactId}
            className="min-w-0 text-sm"
            detail={
              p.jobTitle || p.email ? (
                <>
                  {p.jobTitle}
                  {p.email ? <span className="block break-all">{p.email}</span> : null}
                </>
              ) : undefined
            }
          >
            <Link href={`/contacts/${p.contactId}`} className="font-medium text-foreground hover:text-accent-700 hover:underline">
              {p.name}
            </Link>
          </Person>
          <RowActions
            size="xs"
            label={tc("rowActions", { name: p.name })}
            actions={[
              {
                label: labels.remove,
                tone: "danger",
                run: removeDealContactAction.bind(null, dealId, p.contactId),
                done: tc("toast.removedNamed", { name: p.name }),
                confirm: { ...confirmOptions(labels.removeConfirm), confirmLabel: labels.remove },
              },
            ]}
          />
        </li>
      ))}
    </ul>
  );
}
