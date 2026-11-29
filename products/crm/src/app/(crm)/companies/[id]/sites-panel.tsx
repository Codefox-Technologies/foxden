"use client";

import { useRef, useTransition } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { MapPin, Pencil, Plus, Trash2 } from "lucide-react";
import { Person } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { useConfirm } from "@brand/react/Dialog";
import { confirmOptions } from "@brand/react/overlay";
import { RowActions } from "@brand/react/RowActions";
import { buttonClass, Select } from "@brand/react/controls";
import { toastError } from "@brand/react/toast-store";
import { Popup } from "@/components/popup";
import { RecordCard } from "@/components/record/parts";
import { Field, Input } from "@/components/ui";
import { ModalFooter } from "@/components/modal";
import type { SiteRow } from "@/modules/companies/sites";
import type { ActionState } from "@codefox/shared/http/action";
import {
  addSiteContactAction,
  createSiteAction,
  deleteSiteAction,
  removeSiteContactAction,
  updateSiteAction,
} from "../actions";

interface SitePeopleOption {
  contactId: string;
  name: string;
}

interface SitesPanelLabels {
  title: string;
  addSite: string;
  editSite: string;
  siteName: string;
  address: string;
  region: string;
  save: string;
  empty: string;
  emptyHint: string;
  deleteSite: string;
  deleteSiteConfirm: string;
  peopleHere: string;
  noPeople: string;
  addPerson: string;
  choosePerson: string;
  noneLeft: string;
  noContacts: string;
  removePerson: string;
  removePersonConfirm: string;
}

/**
 * A company's sites, each with the people who work at them.
 *
 * From the Acme scoping call: a customer is a company, its branches are
 * sites, and a contact can sit on more than one of them. The picker only offers
 * this company's own contacts, which is also what the service enforces — a
 * person filed under another company standing in this one's building is a
 * mis-click, not a relationship.
 *
 * A side card of the record pages: read-only, with Add site in its head and a
 * pencil on each site, both opening a dialog, so nothing unfolds in place.
 */
export function SitesPanel({
  companyId,
  sites,
  people,
  labels,
}: {
  companyId: string;
  sites: SiteRow[];
  people: SitePeopleOption[];
  labels: SitesPanelLabels;
}) {
  return (
    <RecordCard
      id="sites"
      title={labels.title}
      head={
        <Popup label={labels.addSite} icon={<Plus className="size-3.5" aria-hidden />} title={labels.addSite} description={labels.emptyHint}>
          <SiteForm action={createSiteAction.bind(null, companyId)} labels={labels} submit={labels.save} />
        </Popup>
      }
    >
      {sites.length === 0 ? (
        <p className="px-5 py-4 text-sm text-muted-foreground">{labels.empty}</p>
      ) : (
        <ul className="divide-y divide-border/60">
          {sites.map((site) => (
            <li key={site.id} className="px-5 py-3.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-sm font-medium">
                    <MapPin size={14} className="shrink-0 text-[var(--fx-accent-ink)]" aria-hidden />
                    <span className="truncate">{site.name}</span>
                  </p>
                  {site.address || site.location ? (
                    <p className="mt-0.5 text-xs text-muted-foreground">{[site.address, site.location].filter(Boolean).join(" · ")}</p>
                  ) : null}
                </div>
                <Popup
                  variant="icon"
                  ariaLabel={`${labels.editSite}: ${site.name}`}
                  icon={<Pencil className="size-3.5" aria-hidden />}
                  title={labels.editSite}
                  dialogSize="md"
                >
                  <EditSite companyId={companyId} site={site} people={people} labels={labels} />
                </Popup>
              </div>
              {site.contacts.length === 0 ? (
                <p className="mt-2 text-xs text-muted-foreground">{labels.noPeople}</p>
              ) : (
                <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1.5">
                  {site.contacts.map((c) => (
                    <li key={c.contactId} className="min-w-0 text-xs">
                      <Person name={c.name} hue={personHue(c.contactId)} person={c.contactId} size="xs">
                        <Link href={`/contacts/${c.contactId}`} className="hover:text-accent-700">
                          {c.name}
                        </Link>
                      </Person>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </RecordCard>
  );
}

/** A site's name, address and region: the Add site dialog's form, and the Edit one's. */
function SiteForm({
  action,
  labels,
  submit,
  site,
}: {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  labels: SitesPanelLabels;
  submit: string;
  site?: SiteRow;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const formRef = useRef<HTMLFormElement>(null);
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("siteSaved"));
  return (
    <form ref={formRef} action={formAction} className="space-y-3">
      <Field label={labels.siteName}>
        <Input name="name" defaultValue={site?.name} required data-autofocus />
      </Field>
      <Field label={labels.address}>
        <Input name="address" defaultValue={site?.address ?? ""} />
      </Field>
      <Field label={labels.region}>
        <Input name="location" defaultValue={site?.location ?? ""} />
      </Field>
      <ModalFooter label={submit} pending={pending} error={state.error} />
    </form>
  );
}

/** Everything about one site in its dialog: its details, the people on it, and deleting it. */
function EditSite({
  companyId,
  site,
  people,
  labels,
}: {
  companyId: string;
  site: SiteRow;
  people: SitePeopleOption[];
  labels: SitesPanelLabels;
}) {
  const tc = useTranslations("common");
  const confirm = useConfirm();
  const [deleting, startDelete] = useTransition();
  const tt = useTranslations("common.toast");
  const [state, action, pending] = useActionState(addSiteContactAction.bind(null, companyId, site.id), {}, { saved: tt("personAdded") });
  const attached = new Set(site.contacts.map((c) => c.contactId));
  const available = people.filter((p) => !attached.has(p.contactId));
  const remove = () =>
    // One click otherwise drops the site and every membership on it, with no undo.
    void confirm({ ...confirmOptions(labels.deleteSiteConfirm), confirmLabel: labels.deleteSite }).then((yes) => {
      if (!yes) return;
      startDelete(async () => {
        try {
          await deleteSiteAction(companyId, site.id);
        } catch (error) {
          toastError(labels.deleteSite, error);
        }
      });
    });

  return (
    <>
      <SiteForm action={updateSiteAction.bind(null, companyId, site.id)} labels={labels} submit={tc("save")} site={site} />

      <section className="mt-6 border-t border-border/60 pt-4">
        <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{labels.peopleHere}</h3>
        {site.contacts.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">{labels.noPeople}</p>
        ) : (
          <ul className="mt-2 divide-y divide-border/60">
            {site.contacts.map((c) => (
              <li key={c.contactId} className="flex items-center justify-between gap-2 py-2">
                <Person name={c.name} hue={personHue(c.contactId)} person={c.contactId} size="sm" detail={c.jobTitle} className="min-w-0 text-sm" />
                <RowActions
                  size="xs"
                  label={tc("rowActions", { name: c.name })}
                  actions={[
                    {
                      label: labels.removePerson,
                      tone: "danger",
                      run: removeSiteContactAction.bind(null, companyId, site.id, c.contactId),
                      done: tc("toast.removedNamed", { name: c.name }),
                      confirm: { ...confirmOptions(labels.removePersonConfirm), confirmLabel: labels.removePerson },
                    },
                  ]}
                />
              </li>
            ))}
          </ul>
        )}
        {/* Only this company's contacts, minus whoever is already here. An empty
            list says so rather than rendering a picker that can pick nothing —
            and says WHICH empty it is, because "everyone is already here" is a lie
            on a company that has no contacts at all. */}
        {available.length === 0 ? (
          <p className="mt-3 text-xs text-muted-foreground">{people.length === 0 ? labels.noContacts : labels.noneLeft}</p>
        ) : (
          <form action={action} className="mt-3 flex gap-1.5">
            <Select name="contactId" defaultValue="" required aria-label={labels.addPerson} className="fx-input-sm min-w-0 flex-1">
              <option value="" disabled>
                {labels.choosePerson}
              </option>
              {available.map((p) => (
                <option key={p.contactId} value={p.contactId}>
                  {p.name}
                </option>
              ))}
            </Select>
            <button type="submit" disabled={pending} className={buttonClass({ size: "sm" })}>
              <Plus className="size-3.5" aria-hidden />
              {labels.addPerson}
            </button>
          </form>
        )}
        {state.error ? (
          <p className="mt-1 text-xs text-danger-600" role="alert">
            {state.error}
          </p>
        ) : null}
      </section>

      <div className="mt-6 border-t border-border/60 pt-4">
        <button type="button" onClick={remove} disabled={deleting} className="inline-flex items-center gap-1.5 text-xs font-medium text-danger-600 hover:underline disabled:opacity-60">
          <Trash2 className="size-3.5" aria-hidden />
          {labels.deleteSite}
        </button>
      </div>
    </>
  );
}
